// window.screen and screen.orientation (web/window.js; SPEC §4.12 "Orientation"): type / angle from env()'s `angle` as
// Chromium computes them, lock() → __nnWeb.orientationLock (the fake platform records it) resolving once the screen is
// in an orientation the lock allows (__webTest.setEnv + emit "env": what native reports after the turn), AbortError for
// a superseded lock, unlock(), the change event and window's orientationchange. Each step runs, then the run loop drains.
var S = { log: [], settled: [] };
function turn(angle) {
  var landscape = angle % 180 !== 0;
  var e = JSON.stringify({ angle: angle, width: landscape ? 874 : 402, height: landscape ? 402 : 778, screenWidth: landscape ? 874 : 402, screenHeight: landscape ? 402 : 874, scale: 3 });
  __webTest.setEnv(e);
  __webTest.emit("env", e); // (the report carries the whole environment)
}
// the documented snippet's island (test-fixtures/app/orientation.tsx) on a screen; its lock()'s outcome in __soSettled
var K = "[project]/app/orientation.tsx";
function mount(name, screenId, rootId) { return __nnMountIsland(rootId, K, "default", JSON.stringify({ name: name }), screenId); }
function count(type) { return __webTest.calls().filter(function (c) { return c === "orientationLock " + type; }).length; }
function settledIslands() { return (globalThis.__soSettled || []).join(); }
function settle(p, name) { p.then(function () { S.settled.push(name + " ok"); }, function (e) { S.settled.push(name + " " + e.name); }); }
globalThis.__scenario = [
  {
    name: "a stable screen, its orientation from the angle",
    run() {
      nn.check(window.screen === window.screen && screen.orientation === screen.orientation, "screen and screen.orientation are the same objects each read");
      nn.check(screen.width === 402 && screen.height === 874 && screen.colorDepth === 24, "screen's sizes: " + [screen.width, screen.height]);
      nn.check(screen.orientation.type === "portrait-primary" && screen.orientation.angle === 0, "portrait at 0: " + screen.orientation.type + " " + screen.orientation.angle);
      nn.check(String(screen.orientation) === "[object ScreenOrientation]" && String(screen) === "[object Screen]", "toStringTag");
      nn.check(typeof ScreenOrientation === "function" && screen.orientation instanceof ScreenOrientation && screen instanceof Screen, "ScreenOrientation / Screen globals");
      var threw = null;
      try { new ScreenOrientation(); } catch (e) { threw = e; }
      nn.check(threw instanceof TypeError, "Illegal constructor");
      screen.orientation.addEventListener("change", function () { S.log.push("change " + screen.orientation.type + " " + screen.orientation.angle); });
      window.addEventListener("orientationchange", function () { S.log.push("orientationchange"); });
      window.addEventListener("resize", function () { S.log.push("resize"); });
      nn.check(__webTest.calls().indexOf("observe env") >= 0, "a change listener starts the env reports");
    },
  },
  {
    name: "lock('landscape'): the page's lock, resolved once turned",
    run() {
      settle(screen.orientation.lock("landscape"), "landscape");
    },
  },
  {
    name: "not before the turn",
    run() {
      nn.check(__webTest.calls().indexOf("orientationLock landscape") >= 0, "native is asked: " + __webTest.calls().join());
      nn.check(S.settled.length === 0, "pending until the screen turns: " + S.settled.join());
      turn(90);
    },
  },
  {
    name: "turned counter-clockwise: landscape-primary",
    run() {
      nn.check(S.settled.join() === "landscape ok", "resolved: " + S.settled.join());
      nn.check(screen.orientation.type === "landscape-primary" && screen.orientation.angle === 90, "landscape-primary 90: " + screen.orientation.type + " " + screen.orientation.angle);
      nn.check(S.log.join() === "change landscape-primary 90,orientationchange,resize", "change, orientationchange, then resize: " + S.log.join());
      S.log = []; S.settled = [];
      turn(270); // a half turn (only the angle changes)
    },
  },
  {
    name: "a half turn: change without resize",
    run() {
      nn.check(S.log.join() === "change landscape-secondary 270,orientationchange", "the half turn: " + S.log.join());
      S.log = [];
      settle(screen.orientation.lock("landscape-secondary"), "already");
    },
  },
  {
    name: "already in the orientation: resolved at once",
    run() {
      nn.check(S.settled.join() === "already ok", "resolved: " + S.settled.join());
      S.settled = [];
      settle(screen.orientation.lock("portrait"), "first");
      settle(screen.orientation.lock("portrait-primary"), "second");
    },
  },
  {
    name: "a second lock aborts the first; unlock aborts the pending one",
    run() {
      nn.check(S.settled.join() === "first AbortError", "AbortError for the superseded lock: " + S.settled.join());
      S.settled = [];
      screen.orientation.unlock();
      nn.check(__webTest.calls().indexOf("orientationLock ") >= 0, "unlock asks native with no type: " + __webTest.calls().join());
    },
  },
  {
    name: "unlock's abort; bad types",
    run() {
      nn.check(S.settled.join() === "second AbortError", "unlock() rejects the pending lock: " + S.settled.join());
      S.settled = [];
      settle(screen.orientation.lock("sideways"), "bad");
    },
  },
  {
    name: "TypeError for a bad type; ignored where native ignores locks",
    run() {
      nn.check(S.settled.join() === "bad TypeError", "an OrientationLockType outside the enum: " + S.settled.join());
      S.settled = [];
      __webTest.setEnv(JSON.stringify({ lockIgnored: true }));
      settle(screen.orientation.lock("portrait"), "ignored");
    },
  },
  {
    name: "ignored: resolved without a turn",
    run() {
      nn.check(S.settled.join() === "ignored ok", "an iPad's answer resolves at once: " + S.settled.join());
      turn(0);
      nn.check(screen.orientation.type === "portrait-primary", "back to portrait");
    },
  },
  // A page's lock()/unlock() are that page's (the skeptic's must-fix): its effect's cleanup runs while another page is
  // shown (islands.js `__nnLeaving`), so its unlock() must neither reach native (which unlocks the page shown) nor abort
  // the shown page's pending lock.
  {
    name: "router.replace A -> B, both with the documented snippet: A's cleanup leaves B's lock alone",
    run() {
      __webTest.setEnv(JSON.stringify({ lockIgnored: false })); // (an iPhone again: the step above was an iPad's)
      S.a = mount("A", 61, -61);
      nn.check(count("landscape") === 2, "A's effect locks: " + __webTest.calls().join());
      turn(90);
    },
  },
  {
    name: "turned back (so that B's lock waits for its turn)",
    run() {
      nn.check(settledIslands() === "A ok", "A locked: " + settledIslands());
      globalThis.__soSettled = [];
      turn(0);
    },
  },
  {
    name: "B mounted, then A unmounted (its cleanup's unlock)",
    run() {
      S.unlocks = count("");
      mount("B", 62, -62);
      nn.check(settledIslands() === "", "B pending right after its mount: " + settledIslands());
      __nnUnmountScreen(61);
      nn.check(count("") === S.unlocks, "A's cleanup unlock() does not reach native (it would unlock B, shown): " + (count("") - S.unlocks) + " unlock calls");
    },
  },
  {
    name: "B's lock is still pending, and resolves on the turn",
    run() {
      nn.check(settledIslands() === "", "B's lock is not aborted by A's cleanup: " + settledIslands());
      turn(90);
    },
  },
  {
    name: "A locked from a handler, B pushed over it, back: B's cleanup leaves A's lock alone",
    run() {
      nn.check(settledIslands() === "B ok", "B locked once turned: " + settledIslands());
      globalThis.__soSettled = [];
      settle(screen.orientation.lock("landscape"), "A handler");
      S.pushed = mount("B2", 63, -63);
      S.unlocks = count("");
      __nnUnmountScreen(63); // (back: the pushed page is popped)
      nn.check(count("") === S.unlocks, "B's cleanup unlock() does not reach native (it would unlock A, shown again)");
    },
  },
  {
    name: "a page parked under a push: its cleanup unlock() is its own; shown again, its effect locks again",
    run() {
      S.parked = mount("P", 64, -64);
      var locks = count("landscape");
      S.unlocks = count("");
      __nnFreezeRoute([S.parked], JSON.stringify({ pathname: "/p", search: "", params: {}, segments: ["p"], screen: 64 }));
      __nnParkIslands([S.parked]);
      nn.check(count("") === S.unlocks, "the parked page's cleanup unlock() does not reach native (the page pushed over it is shown)");
      __nnFreezeRoute([S.parked], null); // (back: shown again)
      nn.check(count("landscape") === locks + 1, "shown again: its effect locks again: " + (count("landscape") - locks));
    },
  },
  {
    name: "an unlock() of the page shown (a handler) still unlocks it",
    run() {
      S.unlocks = count("");
      screen.orientation.unlock();
      nn.check(count("") === S.unlocks + 1, "the shown page's unlock() reaches native");
      __nnUnmountScreen(62); __nnUnmountScreen(64);
    },
  },
];
