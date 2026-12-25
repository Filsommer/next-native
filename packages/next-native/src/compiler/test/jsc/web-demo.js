// The demo's /web-apis island (app/web-apis/web-apis-demo.tsx) with its real libraries: SWR fetching /api/time
// (web-server.mjs answers like app/api/time/route.ts), zod, zustand persist + nanoid, matchMedia, rAF, AbortController.
var DEMO = "[project]/apps/demo/app/web-apis/web-apis-demo.tsx [app-client] (ecmascript)";
var ENV = { width: 402, height: 778, dark: false, canHover: false, reduceMotion: false, contrastMore: false, scale: 3, screenWidth: 402, screenHeight: 874 };
var text = function () { return nn.text(-1); };
var tap = function (label) { var b = nn.byText(-1, label); nn.check(!!b, "button " + label); if (b) nn.tap(b); };
var S = {};

globalThis.__scenario = [
  {
    name: "mount",
    run() {
      __nnSetRoute(JSON.stringify({ pathname: "/web-apis", search: "", params: {}, screen: 1 }));
      __nnMountIsland(-1, DEMO, "default", "{}", 1);
      nn.check(/Loading…/.test(text()) && /Light scheme · narrow viewport/.test(text()) && /Frames: 0/.test(text()) && /Idle/.test(text()), "first render: " + text());
    },
  },
  {
    name: "SWR fetched /api/time, zod parsed it",
    run() {
      nn.check(/\d\d:\d\d:\d\d/.test(text()) && /Visit 1 · test/.test(text()), "server time shown: " + text().slice(0, 80));
      tap("Refresh");
    },
  },
  {
    name: "SWR revalidated; zustand persist + nanoid",
    run() {
      nn.check(/Visit 2 · test/.test(text()), "mutate() refetched (the cookie counted the visit)");
      tap("Add id");
      tap("Add id");
    },
  },
  {
    name: "ids persisted to localStorage",
    run() {
      var saved = JSON.parse(localStorage.getItem("nn-web-apis-ids"));
      var ids = saved.state.ids;
      nn.check(ids.length === 2 && ids.every(function (id) { return /^[A-Za-z0-9_-]{10}$/.test(id); }), "nanoid ids in localStorage: " + ids.join());
      nn.check(text().indexOf("2 saved, last " + ids[1]) >= 0, "rendered from the store");
      __webTest.emit("env", JSON.stringify(Object.assign({}, ENV, { dark: true, width: 800, height: 380 })));
    },
  },
  {
    name: "matchMedia listeners re-rendered",
    // the animation loop Start began runs until the next step stops it: settled once it counted the frames checked there
    drain: function () { var m = /Frames: (\d+)/.exec(text()); return !!m && Number(m[1]) > 20 && / fps/.test(text()); },
    run() {
      nn.check(/Dark scheme · wide viewport/.test(text()), "dark + wide after the environment changed");
      tap("Start");
    },
  },
  {
    name: "requestAnimationFrame ran (drained until 21 frames)",
    run() {
      S.frames = Number(/Frames: (\d+)/.exec(text())[1]);
      nn.check(S.frames > 20 && / fps/.test(text()), "frames counted: " + S.frames);
      tap("Stop");
    },
  },
  {
    name: "stopped; slow request then cancel",
    run() {
      nn.check(!/ fps/.test(text()), "stopped");
      tap("Slow request");
      nn.check(/Waiting 3 s/.test(text()), "waiting");
      setTimeout(function () { tap("Cancel"); }, 50);
    },
  },
  {
    name: "AbortController cancelled the fetch",
    run() { nn.check(/Cancelled \(AbortError\)/.test(text()), "cancelled: " + text().slice(-60)); },
  },
];
