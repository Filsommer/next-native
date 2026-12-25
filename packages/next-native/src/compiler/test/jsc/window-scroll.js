// The window's scroll position for client code (web/window.js, web/document.js): the
// harness answers "page" from __test.setPage and records "pageScrollTo" calls (formOps); __webTest.emit("scroll") is
// what native reports after page scrolls ({end: true}: the page came to rest). Each step runs, then the run loop drains
// (timers and requested frames).
var S = { log: [] };
globalThis.__scenario = [
  {
    name: "offsets and sizes without a listener",
    run() {
      __test.setPage(JSON.stringify({ y: 120.5 }));
      nn.check(window.scrollY === 120.5 && window.pageYOffset === 120.5 && window.scrollX === 0 && window.pageXOffset === 0, "scrollY / pageYOffset are the page's offset: " + window.scrollY);
      var root = __nnDocument.documentElement;
      nn.check(__nnDocument.scrollingElement === root, "document.scrollingElement is the root (standards mode)");
      nn.check(root.scrollTop === 120.5 && root.scrollLeft === 0, "documentElement.scrollTop: " + root.scrollTop);
      nn.check(root.clientHeight === 778 && root.clientWidth === 402 && root.scrollHeight === 3000 && root.scrollWidth === 402,
        "the root's client size is the viewport, its scroll size the viewport plus the scroll range: " + [root.clientWidth, root.clientHeight, root.scrollWidth, root.scrollHeight]);
      nn.check(__nnDocument.body.scrollTop === 0, "body.scrollTop is 0 (standards mode)");
      __nnDocument.body.scrollTop = 50;
      nn.check(__test.formOps().join() === "", "setting body.scrollTop does nothing (standards mode)");
      nn.check(__webTest.calls().indexOf("observe scroll") < 0, "nothing is reported while nobody listens");
    },
  },
  {
    name: "scrollTo / scroll / scrollBy / scrollTop =",
    run() {
      window.scrollTo(0, 500);
      window.scrollTo({ top: 0, behavior: "smooth" });
      window.scroll({ left: 0 });
      window.scrollBy(0, -20);
      window.scrollBy({ top: 30, behavior: "instant" });
      __nnDocument.documentElement.scrollTop = 40;
      __nnDocument.scrollingElement.scrollTo({ top: NaN });
      window.scrollTo({});
      var ops = __test.formOps();
      nn.check(ops.join("|") === [
        'pageScrollTo {"behavior":"auto","x":0,"y":500}', 'pageScrollTo {"behavior":"smooth","y":0}', 'pageScrollTo {"behavior":"auto","x":0}',
        'pageScrollTo {"behavior":"auto","by":true,"x":0,"y":100.5}', 'pageScrollTo {"behavior":"instant","by":true,"y":150.5}', 'pageScrollTo {"behavior":"auto","y":40}',
        'pageScrollTo {"behavior":"auto","y":0}'].join("|"), "scrollTo(x, y), options, scrollBy from where the page is, scrollTop =, NaN as 0, {} scrolls nowhere: " + ops.join("|"));
      var threw = null;
      try { window.scrollTo({ top: 1, behavior: "fast" }); } catch (e) { threw = e; }
      nn.check(threw instanceof TypeError && __test.formOps().join() === "", "an unknown behavior is a TypeError (ScrollBehavior enum)");
    },
  },
  {
    name: "listeners: one scroll event per frame, before rAF callbacks",
    run() {
      S.w = function (e) { S.log.push("w:" + window.scrollY + ":" + e.isTrusted + ":" + e.cancelable); };
      S.d = function () { S.log.push("d"); };
      S.end = function () { S.log.push("end:" + window.scrollY); };
      window.addEventListener("scroll", S.w);
      __nnDocument.addEventListener("scroll", S.d);
      window.addEventListener("scrollend", S.end, { once: true });
      nn.check(__webTest.calls().indexOf("observe scroll") >= 0, "a scroll listener starts native's reports");
      __test.setPage(JSON.stringify({ y: 300 }));
      __webTest.emit("scroll", "{}");
      __webTest.emit("scroll", "{}");
      __webTest.emit("scroll", "{}");
      requestAnimationFrame(function () { S.log.push("raf"); });
      S.log.push("sync");
    },
  },
  {
    name: "scroll dispatched at the frame",
    run() {
      nn.check(S.log.join() === "sync,w:300:true:false,d,raf", "three reports in one frame: one scroll event (window and document listeners), before the frame's rAF callback: " + S.log.join());
      S.log = [];
      __test.setPage(JSON.stringify({ y: 310 }));
      __webTest.emit("scroll", "{}");
      __webTest.emit("scroll", JSON.stringify({ end: true }));
    },
  },
  {
    name: "a report whose offset was already dispatched",
    run() {
      nn.check(S.log.join() === "w:310:true:false,d,end:310", "the last scroll, then scrollend: " + S.log.join());
      S.log = [];
      __webTest.emit("scroll", "{}"); // native's report of a change the previous frame already read (y 310)
    },
  },
  {
    name: "no event without a change",
    run() {
      nn.check(S.log.join() === "", "no scroll event at an offset already dispatched: " + S.log.join());
      S.log = [];
      requestAnimationFrame(function () { S.log.push("raf"); });
    },
  },
  {
    name: "no scroll event without a report",
    run() {
      nn.check(S.log.join() === "raf", "a frame without a page scroll dispatches no scroll event: " + S.log.join());
    },
  },
  {
    name: "the last listener removed stops native's reports",
    run() {
      var count = function (call) { return __webTest.calls().filter(function (c) { return c === call; }).length; };
      // scrollend was a once listener (gone after its event); the document's listeners are the window's
      window.removeEventListener("scroll", S.w);
      nn.check(count("unobserve scroll") === 0, "a scroll listener left (the document's): native keeps reporting");
      __nnDocument.removeEventListener("scroll", S.d);
      nn.check(count("unobserve scroll") === 1, "no scroll or scrollend listener left: native stops its page scroll reports");
      S.log = [];
      __test.pageReads();
      __test.setPage(JSON.stringify({ y: 400 }));
      __webTest.emit("scroll", "{}"); // a report already on its way when the listener went
      __webTest.emit("scroll", JSON.stringify({ end: true }));
      S.count = count;
    },
  },
  {
    name: "a late report costs nothing",
    run() {
      S.reads = __test.pageReads();
      nn.check(S.log.join() === "" && S.reads === 0, "a report after the last listener went: no event, no page read: " + S.log.join() + " " + S.reads);
      window.addEventListener("scrollend", S.end);
      nn.check(S.count("observe scroll") === 2, "a listener added again starts the reports again");
      __test.setPage(JSON.stringify({ y: 420 }));
      __webTest.emit("scroll", "{}");
      __webTest.emit("scroll", JSON.stringify({ end: true }));
    },
  },
  {
    name: "reports again",
    run() {
      nn.check(S.log.join() === "end:420", "scrollend dispatched again: " + S.log.join());
      window.removeEventListener("scrollend", S.end);
      nn.check(S.count("unobserve scroll") === 2, "and stopped again with its last listener");
    },
  },
  {
    name: "a back swipe's end: the page shown again reads the page left's scroll in its effects, then its own as a scroll event (racketshop-followups)",
    run() {
      var log = function () { var l = globalThis.__fx.join(", "); globalThis.__fx.length = 0; return l; };
      var route = function (p) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [] }); };
      globalThis.__fx = globalThis.__fx || [];
      __test.setPage(JSON.stringify({ y: 0 }));
      __test.setRect(0, JSON.stringify({ x: 0, y: 100, width: 402, height: 20, connected: true }));
      __nnSetRoute(route("/"), -7600);
      S.home = __nnMountIsland(-120, "[project]/app/revisit.tsx", "ScrollRead", "{}", -7600);
      var first = log();
      nn.check(first === "read 0 100", "mounted: " + first);
      __test.formOps();
      // scrolled to 938, then a push: the page is parked (its effects clean up)
      __test.setPage(JSON.stringify({ y: 938 }));
      __nnFreezeRoute([S.home], route("/"));
      __nnParkIslands([S.home]);
      // the page pushed is at its top; a back swipe holds the route, NNRouter.pop shows the parked page and restores its
      // offset (938: its rect 100 - 938) before the swipe ends
      __test.setPage(JSON.stringify({ y: 0 }));
      __nnHoldRoute(true);
      __nnFreezeRoute([S.home], null);
      __test.setPage(JSON.stringify({ y: 938 }));
      __test.setRect(0, JSON.stringify({ x: 0, y: -838, width: 402, height: 20, connected: true }));
      nn.check(log() === "", "held while the finger moves");
      __nnHoldRoute(false);
      var shown = log();
      nn.check(shown === "read 0 100", "the effects read the page left's scroll and rects as at that offset (Chrome: 0, before its scroll restore): " + shown);
      var ops = __test.formOps().filter(function (o) { return o.indexOf("pageScrollTo") === 0; });
      nn.check(ops.join() === "", "their scrollBy moves no native page (the restore after them wins, as Chrome's): " + ops.join());
      nn.check(window.scrollY === 938, "after them, the page's own offset");
    },
  },
  {
    name: "the page's own offset comes as a scroll event",
    run() {
      nn.check(globalThis.__fx.join() === "scroll 938", "one scroll event at the restored offset: " + globalThis.__fx.join());
      globalThis.__fx.length = 0;
      // a cancelled swipe (the page left comes back at its own offset): nothing shifts
      __test.setPage(JSON.stringify({ y: 938 }));
      __nnHoldRoute(true);
      __nnHoldRoute(false);
      nn.check(window.scrollY === 938 && globalThis.__fx.join() === "", "no shift after a hold that ends where it began");
      // Android's back: no hold, and its calls come after its own restore of the page's offset; it says the page left's
      // first (NNScreen.restoreSegment → __nnLeftScroll)
      __nnFreezeRoute([S.home], JSON.stringify({ pathname: "/", search: "", params: {}, segments: [] }));
      __nnParkIslands([S.home]);
      globalThis.__fx.length = 0;
      __nnLeftScroll(0, 0);
      __test.setPage(JSON.stringify({ y: 938 }));
      __nnFreezeRoute([S.home], null);
      __nnLeftScroll(0, null);
      var shown = globalThis.__fx.join(", ");
      globalThis.__fx.length = 0;
      nn.check(shown === "read 0 100", "Android's order: the effects read the page left's scroll: " + shown);
      nn.check(window.scrollY === 938, "after them, the page's own offset (Android)");
      __nnUnmountScreen(-7600);
    },
  },
];
