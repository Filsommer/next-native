// ResizeObserver, IntersectionObserver and element geometry over native layout (web/observers.js, forms.js "rect"):
// the harness answers "rect" from __test.setRect; __webTest.emit("layout") is what native sends after layout and scroll.
var S = {};
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
const at = (y, h, w) => JSON.stringify({ connected: true, x: 0, y: y, width: w || 100, height: h, contentWidth: (w || 100) - 20, contentHeight: h - 10,
  clientWidth: w || 100, clientHeight: h, scrollWidth: 250, scrollHeight: h, scrollTop: 0, scrollLeft: 0 });
globalThis.__scenario = [
  {
    name: "intersection observers read the same layout before callbacks run",
    run() {
      const target = { nnId: 1601 }, seen = [];
      __test.setRect(1601, at(30, 40));
      S.batch = { target, seen, calls: __test.rectsCalls(), phase: "drain" };
      // Whichever observer runs first can take the pending entry of the other one.
      const observe = function (entries, self) {
        const other = self === S.batch.a ? S.batch.b : S.batch.a;
        const entry = entries[0];
        seen.push(entry.boundingClientRect.height);
        nn.check(entries.length === 1 && entry.target === target && self.takeRecords().length === 0, "own records drained");
        if (seen.length !== 1) return;
        if (S.batch.phase === "drain") {
          const taken = other.takeRecords();
          nn.check(taken.length === 1 && taken[0].target === target && other.takeRecords().length === 0, "pending peer record once");
        } else if (S.batch.phase === "resize") {
          __test.setRect(1601, at(60, 90));
        } else if (S.batch.phase === "throw") {
          throw new Error("observer test");
        } else if (S.batch.phase === "disconnect") other.disconnect();
        else other.unobserve(target);
      };
      S.batch.a = new IntersectionObserver(observe, { threshold: 0.5 });
      S.batch.b = new IntersectionObserver(observe, { threshold: 0.5 });
      S.batch.a.observe(target);
      S.batch.b.observe(target);
      nn.check(!seen.length, "observe does not notify inline");
    },
  },
  {
    name: "drained, moved, throwing and removed observers",
    run() {
      const b = S.batch;
      nn.check(__test.rectsCalls() === b.calls + 1 && __test.rectsLast() === 1,
        "observers sharing a target measure it once per delivery, got " + (__test.rectsCalls() - b.calls) + " reads");
      nn.check(b.seen.join() === "40", "no second callback after takeRecords: " + b.seen);
      const move = (phase, y, h, expected) => {
        b.seen.length = 0;
        b.phase = phase;
        __test.setRect(1601, at(y, h));
        __webTest.emit("layout", "{}");
        nn.check(b.seen.join() === expected, phase + " records: " + b.seen);
      };
      // Partly visible, below the 50% threshold. A far-off target can skip the next layout.
      move("resize", -55, 65, "65,65");
      const report = globalThis.reportError, errors = [];
      globalThis.reportError = (err) => errors.push(err.message);
      try { move("throw", 60, 90, "90,90"); } finally { globalThis.reportError = report; }
      nn.check(errors.join() === "observer test", "callback error reported once");
      move("unobserve", -40, 45, "45");
      b.a.observe(b.target);
      b.b.observe(b.target);
      move("disconnect", 30, 50, "50");
      b.a.disconnect();
      b.b.disconnect();
    },
  },
  {
    name: "observer batches preserve target order and separate expanded roots",
    run() {
      const first = { nnId: 1602 }, second = { nnId: 1603 }, seen = [];
      __test.setRect(first.nnId, at(20, 40));
      __test.setRect(second.nnId, at(850, 40));
      const collect = (entries) => seen.push(entries.map((e) => e.target.nnId + ":" + e.isIntersecting).join());
      const a = new IntersectionObserver(collect);
      const b = new IntersectionObserver(collect, { rootMargin: "0px 0px 100px" });
      const c = new IntersectionObserver(collect);
      a.observe(first);
      b.observe(second);
      c.observe(second);
      c.observe(first);
      const calls = __test.rectsCalls();
      __webTest.emit("layout", '{"scroll":true}');
      nn.check(__test.rectsCalls() - calls === 2, "one geometry call per viewport band");
      nn.check(seen.join("|") === "1602:true|1603:true|1603:false,1602:true", "target order and margin: " + seen);
      for (const io of [a, b, c]) io.disconnect();
    },
  },
  {
    name: "distant targets share one final timer and geometry read",
    run() {
      const t = { nnId: 1604 }, seen = [];
      const observers = Array.from({ length: 3 }, () => new IntersectionObserver(([entry]) => seen.push(entry.isIntersecting)));
      __test.setRect(t.nnId, at(5000, 40));
      for (const io of observers) io.observe(t);
      __webTest.emit("layout", "{}");
      const later = globalThis.setTimeout, cancel = globalThis.clearTimeout, now = Date.now;
      const timers = new Map();
      let clock = now(), id = 0;
      try {
        Date.now = () => clock;
        globalThis.setTimeout = (f) => { timers.set(++id, f); return id; };
        globalThis.clearTimeout = (key) => timers.delete(key);
        const before = __test.rectsCalls();
        __webTest.emit("layout", "{}");
        nn.check(__test.rectsCalls() === before, "no native read for distant targets");
        observers[2].disconnect();
        nn.check(timers.size === 1, "one settle timer, got " + timers.size);
        __test.setRect(t.nnId, at(10, 40));
        clock += 250;
        for (const f of [...timers.values()]) f();
        nn.check(__test.rectsCalls() === before + 1 && seen.join() === "false,false,false,true,true",
          "one final read, excluding disconnected observer: " + (__test.rectsCalls() - before) + " reads, " + seen);
      } finally {
        for (const io of observers) io.disconnect();
        globalThis.setTimeout = later;
        globalThis.clearTimeout = cancel;
        Date.now = now;
      }
    },
  },
  {
    name: "visible rows when the list scrolls but the page stays still",
    run() {
      // The native rects result includes the part left after ancestor clipping.
      // Omitting it here would model a page scroll instead of an inner scroll box.
      const visible = new Set(), rows = Array.from({ length: 76 }, (_, i) => ({ nnId: 1700 + i }));
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) e.isIntersecting ? visible.add(e.target) : visible.delete(e.target);
      }, { threshold: 0.01 });
      for (const row of rows) io.observe(row);
      let bad;
      for (let frame = 0; frame <= 88; frame++) {
        const offset = (44 - Math.abs(44 - frame)) * 36;
        const want = [];
        for (let i = 0; i < rows.length; i++) {
          const y = 40 + i * 36 - offset;
          const top = Math.max(0, y), bottom = Math.min(520, y + 36);
          const clipped = bottom < top ? null : [0, top, 380, bottom - top];
          __test.setRect(rows[i].nnId, JSON.stringify({ connected: true, x: 0, y, width: 380, height: 36, visible: clipped }));
          if (y < 520 && y + 36 > 0) want.push(rows[i]);
        }
        __webTest.emit("layout", JSON.stringify(frame % 2 ? { scroll: true } : { scrolled: true }));
        if (visible.size !== want.length || want.some((row) => !visible.has(row))) bad ??= "frame " + frame;
      }
      io.disconnect();
      nn.check(!bad, "every visible row matches after each layout, including the return: " + bad);
    },
  },
  {
    name: "observe: initial entries",
    run() {
      __test.setRect(901, at(1000, 40)); // below the 778 pt viewport
      __test.setRect(902, at(10, 50));
      S.io = []; S.ro = [];
      S.sentinel = { nnId: 901 };
      new IntersectionObserver(function (es) { es.forEach(function (e) { S.io.push(e.isIntersecting + ":" + e.intersectionRatio); }); }, { rootMargin: "0px 0px 100px" }).observe(S.sentinel);
      S.box = { nnId: 902 };
      new ResizeObserver(function (es) { es.forEach(function (e) { S.ro.push(e.contentRect.width + "x" + e.contentRect.height + "/" + e.borderBoxSize[0].blockSize); }); }).observe(S.box);
    },
  },
  {
    name: "initial entries delivered",
    run() {
      nn.check(S.io.join() === "false:0", "IntersectionObserver: the first entry reports the target outside the root: " + S.io.join());
      nn.check(S.ro.join() === "80x40/50", "ResizeObserver: the first entry has the content box: " + S.ro.join());
      __test.setRect(901, at(850, 40)); // scrolled within the 100 px bottom margin
      __test.setRect(902, at(10, 90));
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "layout and scroll",
    run() {
      nn.check(S.io.join() === "false:0,true:0.7", "IntersectionObserver: entering the root's 100 px bottom margin (28 of 40 px) is reported once: " + S.io.join());
      nn.check(S.ro.join() === "80x40/50,80x80/90", "ResizeObserver: a new size is reported: " + S.ro.join());
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "geometry of a host instance",
    run() {
      nn.check(S.io.length === 2 && S.ro.length === 2, "no entries when nothing changed");
      // display: none (native: connected, zeros), then removed and deleted by React: one entry each, as Chrome 158
      __test.setRect(902, JSON.stringify({ connected: true, x: 0, y: 0, width: 0, height: 0, contentWidth: 0, contentHeight: 0 }));
      __webTest.emit("layout", "{}");
      nn.check(S.ro.slice(2).join() === "0x0/0", "ResizeObserver: an element that lost its box: " + S.ro.slice(2));
      __test.setRect(902, at(10, 50));
      __webTest.emit("layout", "{}");
      S.box.$deleted = true;
      __webTest.emit("layout", "{}"); __webTest.emit("layout", "{}");
      nn.check(S.ro.slice(3).join() === "80x40/50,0x0/0", "ResizeObserver: an element React deleted, once: " + S.ro.slice(3));
      __test.setRect(0, JSON.stringify(Object.assign(JSON.parse(at(10, 90)), { clientLeft: 1, clientTop: 2 }))); // a 1 px left, 2 px top border
      __nnMountIsland(-40, K("theme"), "Measure", "{}");
    },
  },
  {
    name: "geometry read in an effect",
    run() {
      nn.check(nn.text(-40) === "10:100:100:truncated:1,2", "getBoundingClientRect, scrollWidth > clientWidth (a truncated line), clientLeft / clientTop (Edge's scroll offset read them: NaN): " + nn.text(-40));
      __nnMountIsland(-41, K("theme"), "IdForm", "{}");
    },
  },
  {
    name: "document.getElementById / querySelector(#id)",
    run() {
      var form = __nnDocument.querySelector("#nn-id-form");
      nn.check(form && form.tagName === "FORM" && typeof form.requestSubmit === "function", "the form islands rendered, found by its id");
      nn.check(__nnDocument.getElementById("nn-id-form") === form, "getElementById finds the same instance");
      var cs = getComputedStyle(form);
      nn.check(cs.lineHeight === "20px" && cs.getPropertyValue("font-size") === "14px" && cs.display === "block" && cs.color === "",
        "getComputedStyle: native's resolved values, \"\" for the others: " + [cs.lineHeight, cs.getPropertyValue("font-size"), cs.display, cs.color]);
      nn.check(getComputedStyle({}).display === "" && window.getComputedStyle === getComputedStyle, "no element: empty values; window.getComputedStyle");
    },
  },
  {
    //: an infinite list's rows, each observed in the effect of the page that added them
    name: "200 rows of a scroll box observed one by one",
    run() {
      S.scroll = function (y) {
        __test.setRect(950, JSON.stringify({ connected: true, x: 0, y: 100, width: 300, height: 320, scrollTop: y, scrollLeft: 0 }));
        for (var i = 0; i < 200; i++) __test.setRect(1000 + i, JSON.stringify({ connected: true, x: 0, y: 100 + i * 48 - y, width: 300, height: 48 }));
      };
      S.scroll(0);
      S.calls = __test.rectsCalls();
      S.on = new Set(); S.batches = 0;
      S.rows = new IntersectionObserver(function (es) {
        S.batches++;
        es.forEach(function (e) { if (e.isIntersecting) S.on.add(e.target.nnId - 1000); else S.on.delete(e.target.nnId - 1000); });
      }, { root: { nnId: 950 } });
      for (var i = 0; i < 200; i++) S.rows.observe({ nnId: 1000 + i });
    },
  },
  {
    name: "one check for all of them",
    run() {
      nn.check(__test.rectsCalls() - S.calls === 1 && __test.rectsLast() === 200, "one native read of 200 rects (" + (__test.rectsCalls() - S.calls) + " reads, the last of " + __test.rectsLast() + ")");
      nn.check(S.batches === 1 && S.on.size === 7, "the initial entries, the 7 rows on screen: " + Array.from(S.on));
      S.most = 0; S.sum = 0; S.bad = "";
      // 40 frames of a fling, 33 px each: the box's rows move with its scrollTop
      for (var f = 1; f <= 40; f++) {
        S.scroll(f * 33);
        __webTest.emit("layout", "{}");
        var first = Math.floor((f * 33) / 48), last = Math.floor((f * 33 + 320) / 48), want = [];
        for (var i = first; i <= last; i++) want.push(i);
        if (f * 33 % 48 === 0) want.unshift(first - 1); // edge-adjacent rows intersect
        if (Array.from(S.on).sort(function (a, b) { return a - b; }).join() !== want.join()) S.bad = S.bad || f + ": " + Array.from(S.on) + " want " + want;
        S.most = Math.max(S.most, __test.rectsLast()); S.sum += __test.rectsLast();
      }
      nn.check(!S.bad, "every frame reports the rows on screen: " + S.bad);
      nn.check(S.sum / 40 < 60, "a frame of an element root's own scroll reads the rows near it, not all 200 (" + S.sum / 40 + " on average, at most " + S.most + ")");
      S.rows.disconnect();
      S.calls = __test.rectsCalls();
      __webTest.emit("layout", "{}");
    },
  },
  {
    // vela-eap-scroll-keyboard: a page 20 px over the viewport that rests in the bottom bar's band (it does not scroll):
    // the empty sentinel at 790 to 798 is in view (before: never, so an infinite list never loaded)
    name: "a sentinel in the bottom band of a page that rests there",
    run() {
      __test.setPage(JSON.stringify({ maxY: 0, below: 20 }));
      __test.setRect(903, at(790, 8));
      __test.setRect(904, at(799, 8));
      S.rest = [];
      S.io2 = new IntersectionObserver(function (es) { es.forEach(function (e) { S.rest.push(e.target.nnId + ":" + e.isIntersecting); }); });
      S.io2.observe({ nnId: 903 }); S.io2.observe({ nnId: 904 });
    },
  },
  {
    name: "the sentinel is in view; a page that scrolls again takes it out",
    run() {
      nn.check(S.rest.join() === "903:true,904:false", "the band's part of a resting page is in view, what is below it is not: " + S.rest);
      nn.check(__nnDocument.documentElement.scrollHeight === innerHeight, "its scrollHeight is the viewport's: it does not scroll (" + __nnDocument.documentElement.scrollHeight + ")");
      S.rest = [];
      __test.setPage(JSON.stringify({ maxY: 400, below: 0 }));
      __webTest.emit("layout", "{}");
      nn.check(S.rest.join() === "903:false", "a page that scrolls again: out of view: " + S.rest);
      S.io2.disconnect();
    },
  },
  {
    // edge-signed-in-load: a list whose 30 rows each have a ResizeObserver of their own (a chart per row): after a layout
    // pass every target is read in one native call ("sizes"), where each was a "rect" call of its own (Edge's signed-in
    // workspace: ~4,000 in 40 s, 8 s of the main thread)
    name: "30 ResizeObservers of one target each",
    run() {
      S.charts = [];
      for (var i = 0; i < 30; i++) {
        __test.setRect(1300 + i, at(10 + i * 40, 40, 120));
        (function (i) { new ResizeObserver(function (es) { es.forEach(function (e) { S.charts.push(i + ":" + e.contentRect.width + "x" + e.contentRect.height + "/" + e.borderBoxSize[0].inlineSize); }); }).observe({ nnId: 1300 + i }); })(i);
      }
    },
  },
  {
    name: "one native read for all of them at a layout pass",
    run() {
      nn.check(S.charts.length === 30 && S.charts[0] === "0:100x30/120", "the initial entries: " + S.charts.slice(0, 2));
      S.before = __test.sizesCalls().split(":");
      __test.setRect(1307, at(290, 60, 120));
      var f0 = __nn.formOp, read = []; __nn.formOp = function (op, id) { if (op === "rect" && id >= 1300 && id < 1330) read.push(id); return f0.apply(this, arguments); };
      __webTest.emit("layout", "{}");
      __nn.formOp = f0;
      var after = __test.sizesCalls().split(":");
      nn.check(after[0] - S.before[0] === 1 && after[1] >= 30 && !read.length, "one \"sizes\" call of every target, no \"rect\" call of theirs: " + S.before + " -> " + after + ", rect " + read);
      nn.check(S.charts.slice(30).join() === "7:100x50/120", "the changed one is reported: " + S.charts.slice(30));
    },
  },
];
