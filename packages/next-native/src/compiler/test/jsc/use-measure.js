// react-use-measure's shim (runtime/shims/react-use-measure.js) over native layout: "rect" answers from __test.setRect,
// __webTest.emit("layout", …) is native's report (iOS {"scroll":true}, Android {"scrolled":true} after a scroll).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
var IDS = ["plain", "scroll", "debounced", "split", "offset", "polyfill"];
function el(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function b(id) { return el(id).props["data-bounds"]; }
function all() { return IDS.map(b).join(" "); }
function every(v) { return IDS.map(function () { return v; }).join(" "); }
function put(id, y, w, h) {
  __test.setRect(el(id).id, JSON.stringify({ connected: true, x: 5, y: y, width: w, height: h, offsetWidth: w * 2, offsetHeight: h * 2, contentWidth: w, contentHeight: h }));
}
globalThis.__scenario = [
  {
    name: "mount",
    run: function () {
      globalThis.__lab = __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(all() === every("0,0,0,0"), "zeros on the first render: " + all());
      IDS.concat("merged").forEach(function (id) { put(id, 10, 100, 40); });
    },
  },
  { name: "the observers' first check", run: function () {} },
  {
    name: "the first bounds", run: function () {
      nn.check([b("plain"), b("scroll"), b("split"), b("polyfill")].join(" ") === "5,10,100,40 5,10,100,40 5,10,100,40 5,10,100,40", "measured after the mount: " + all());
      nn.check(b("offset") === "5,10,200,80", "offsetSize: the layout box's size: " + b("offset"));
      var last = __measures[__measures.length - 1];
      nn.check(last === "bottom,height,left,right,top,width,x,y true 5,10,100,40", "the library's keys, frozen: " + last);
      nn.check(b("merged") === "5,10,100,40" && el("merged").props["data-own"] === "DIV", "a second ref on the element: " + b("merged") + " " + el("merged").props["data-own"]);
      globalThis.__renders = __measures.length;
      globalThis.__t = Date.now();
      __webTest.emit("layout", "{}");
    },
  },
  { name: "the debounce passes", run: function () {} },
  {
    name: "nothing changed, then a move without a scroll", run: function () {
      nn.check(__measures.length === __renders, "no render when nothing changed");
      nn.check(b("debounced") === "5,10,100,40", "debounced: its first bounds after the delay: " + b("debounced"));
      IDS.forEach(function (id) { put(id, 30, 100, 40); });
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "a layout pass that only moved it: the library does not hear it", run: function () {
      nn.check(all().split(" ").filter(function (v) { return /^5,30,/.test(v); }).length === 0, "bounds stay: " + all());
      __webTest.emit("layout", '{"scrolled":true}'); // Android's; iOS's below
      setTimeout(function () { globalThis.__early = b("debounced"); }, 20);
    },
  },
  {
    name: "a scroll: those with scroll: true", run: function () {
      nn.check(b("scroll") === "5,30,100,40" && b("split") === "5,30,100,40", "scroll: true follows: " + all());
      nn.check(b("plain") === "5,10,100,40", "without it, not: " + b("plain"));
      nn.check(__early === "5,10,100,40" && b("debounced") === "5,30,100,40", "a debounced one 60 ms later: " + __early + " then " + b("debounced"));
    },
  },
  {
    name: "iOS's report; forceRefresh", run: function () {
      IDS.forEach(function (id) { put(id, 50, 100, 40); });
      __refresh.plain();
      __webTest.emit("layout", '{"scroll":true}');
    },
  },
  {
    name: "both", run: function () {
      nn.check(b("scroll") === "5,50,100,40", "iOS's scroll: " + b("scroll"));
      nn.check(b("plain") === "5,50,100,40", "the third value measures now: " + b("plain"));
      put("plain", 70, 100, 90);
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "a new size", run: function () {
      nn.check(b("plain") === "5,70,100,90", "its content grew: " + b("plain"));
      put("plain", 75, 100, 90); put("split", 75, 100, 40);
      dispatchEvent(new Event("resize"));
      setTimeout(function () { globalThis.__early = b("split"); }, 20);
    },
  },
  {
    name: "the window's resize", run: function () {
      nn.check(b("plain") === "5,75,100,90", "re-measured: " + b("plain"));
      nn.check(__early === "5,50,100,40" && b("split") === "5,75,100,40", "debounce.resize 60 ms later: " + __early + " then " + b("split"));
      var gone = el("merged").id; // native forgets a removed element
      setTimeout(function () { __test.setRect(gone, ""); }, 0);
      nn.tap(nn.byText(-1, "next"));
    },
  },
  {
    // (Chrome 158 with react-use-measure 2.1.7: an element that goes is observed once more, 0 x 0; no layout report here)
    name: "its element left: its observer's last check", run: function () {},
  },
  {
    name: "its element left", run: function () {
      nn.check(!el("merged") && b("kept") === "0,0,0,0", "zeros, as the library's in Chrome: " + b("kept"));
      nn.tap(nn.byText(-1, "next"));
    },
  },
  { name: "another element takes the ref", run: function () { put("merged2", 11, 120, 60); __webTest.emit("layout", "{}"); } },
  {
    name: "the new element's bounds", run: function () {
      nn.check(b("merged2") === "5,11,120,60", "measured: " + b("merged2"));
      // display: none: native answers zeros, still connected (NNFormsBridge noBox)
      __test.setRect(el("plain").id, JSON.stringify({ connected: true, x: 0, y: 0, width: 0, height: 0, offsetWidth: 0, offsetHeight: 0, contentWidth: 0, contentHeight: 0 }));
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "display: none", run: function () {
      nn.check(b("plain") === "0,0,0,0", "zeros: " + b("plain"));
      __nnUnmountIsland(__lab);
    },
  },
  {
    name: "unmounted", run: function () {
      __webTest.emit("layout", '{"scroll":true}');
      dispatchEvent(new Event("resize"));
      nn.check(__nnSizes.observers().active === 0, "no observer left: " + __nnSizes.observers().active);
    },
  },
];
