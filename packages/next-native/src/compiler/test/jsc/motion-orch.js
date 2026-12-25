// whileInView / useInView, variants' orchestration (staggerChildren, delayChildren, stagger(), staggerDirection, when,
// children mounted later, nested), animation controls and the imperative animate() of the motion shim
// (src/runtime/shims/motion.js) in JavaScriptCore over motion-orch-lab.tsx.fixture. Intersections: the harness answers
// "rect" from __test.setRect (id 0: every element not set), `__webTest.emit("layout")` is native's report after a
// layout or scroll (web/observers.js). Expected values are Motion 12.42's (animateVariant / calcChildStagger / stagger).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
var OUT = JSON.stringify({ connected: true, x: 0, y: 5000, width: 100, height: 40, contentWidth: 100, contentHeight: 40, visible: null });
var THIRD = JSON.stringify({ connected: true, x: 0, y: 750, width: 100, height: 84, contentWidth: 100, contentHeight: 84, visible: [0, 750, 100, 84] });
var IN = JSON.stringify({ connected: true, x: 0, y: 100, width: 100, height: 40, contentWidth: 100, contentHeight: 40, visible: [0, 100, 100, 40] });

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function style(id) { var n = byTestId(id); return (n && n.props.style) || {}; }
function log() { return nn.text(byTestId("log")); }
function tap(id) { return nn.tap(byTestId(id)); }
/** the transition of `prop` on element `id`: {dur, delay} (s), or null */
function timing(id, prop) {
  var t = String(style(id).transition || ""), parts = [], depth = 0, cur = "";
  for (var i = 0; i < t.length; i++) {
    var c = t[i];
    if (c === "(") depth++; else if (c === ")") depth--;
    if (c === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  for (var j = 0; j < parts.length; j++) {
    var p = parts[j];
    if (p.indexOf(prop + " ") !== 0) continue;
    var times = p.replace(/\([^)]*\)/g, "").match(/(-?[\d.]+)s/g) || [];
    return { dur: parseFloat(times[0]), delay: parseFloat(times[1] || "0") };
  }
  return null;
}
function near(a, b) { return a != null && Math.abs(a - b) < 0.002; }
function delays(ids, prop) { return ids.map(function (id) { var t = timing(id, prop || "opacity"); return t ? +t.delay.toFixed(3) : null; }); }
function setIn(id, inside) { __test.setRect(byTestId(id).id, inside ? IN : OUT); }

globalThis.__scenario = [
  {
    name: "mount: everything off screen",
    run: function () {
      __test.setRect(0, OUT);
      var IO = globalThis.IntersectionObserver;
      globalThis.__ioMade = 0;
      globalThis.IntersectionObserver = function (cb, o) { globalThis.__ioMade++; return new IO(cb, o); };
      __nnMountIsland(-1, LAB, "default", "{}");
    },
  },
  {
    name: "whileInView: at `initial` until the element intersects",
    run: function () {
      nn.check(style("iv").opacity === 0 && style("iv-once").opacity === 0 && style("iv-list").opacity === 0 && style("iv-0").opacity === 0, "off screen: initial: " + JSON.stringify([style("iv"), style("iv-0")]));
      nn.check(style("iv-anim").opacity === 0.5, "animate under whileInView: its entrance played: " + JSON.stringify(style("iv-anim")));
      nn.check(nn.text(byTestId("probe")) === "out:out", "useInView: false off screen: " + nn.text(byTestId("probe")));
      nn.check(log() === "", "no viewport callback: " + log());
      nn.check(__test.rectsCalls() > 0, "the observers read their targets' rects in one native call per check (\"rects\")");
      nn.check(globalThis.__ioMade === 3, "one IntersectionObserver per root / margin / amount (seven watchers, three option sets): " + globalThis.__ioMade);
      ["iv", "iv-once", "iv-anim", "iv-list", "probe", "reduced"].forEach(function (id) { setIn(id, true); });
      __test.setRect(byTestId("iv-half").id, THIRD); // 28 of its 84 px in the 778 px viewport: a third
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "entered: whileInView's state, children staggered (delayChildren + staggerChildren; a child's own delay wins)",
    run: function () {
      nn.check(style("iv").opacity === 1 && /opacity 0.3s/.test(style("iv").transition), "iv: whileInView with Motion's default ease: " + JSON.stringify(style("iv")));
      nn.check(log() === "enter", "onViewportEnter once: " + log());
      nn.check(style("iv-half").opacity === 0, "amount 0.5 with a third shown: not in view (Chromium: not intersecting below the threshold): " + JSON.stringify(style("iv-half")));
      nn.check(style("iv-once").opacity === 1 && /translateY\(0px\)/.test(style("iv-once").transform), "once: entered: " + JSON.stringify(style("iv-once")));
      nn.check(style("iv-anim").opacity === 1 && near(timing("iv-anim", "opacity").dur, 0.2), "whileInView over animate: " + JSON.stringify(style("iv-anim")));
      nn.check(style("iv-list").opacity === 1 && near(timing("iv-list", "opacity").delay, 0), "the list itself at once: " + style("iv-list").transition);
      nn.check(["iv-0", "iv-1", "iv-2", "iv-own"].every(function (id) { return style(id).opacity === 1; }), "children shown");
      nn.check(JSON.stringify(delays(["iv-0", "iv-1", "iv-2", "iv-own"])) === "[0.2,0.3,0.4,0.7]", "delays 0.2 + 0.1 i, own delay 0.7 (Motion: a child's transition delay replaces the orchestration's): " + delays(["iv-0", "iv-1", "iv-2", "iv-own"]));
      nn.check(nn.text(byTestId("probe")) === "in:in", "useInView: in (and with a -100px bottom margin, once): " + nn.text(byTestId("probe")));
      nn.check(near(timing("reduced", "transform").dur, 0) && near(timing("reduced", "opacity").dur, 0.3), "reducedMotion always: the transform at once, opacity eased: " + style("reduced").transition);
      ["iv", "iv-once", "iv-anim", "iv-list", "probe"].forEach(function (id) { setIn(id, false); });
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "left: back to initial / animate, staggered back by the list's animate-less state; once stays",
    run: function () {
      nn.check(style("iv").opacity === 0 && log() === "enter,leave", "iv back at initial, onViewportLeave: " + JSON.stringify(style("iv")) + " " + log());
      nn.check(style("iv-once").opacity === 1, "once: stays: " + JSON.stringify(style("iv-once")));
      nn.check(style("iv-anim").opacity === 0.5, "back to animate: " + JSON.stringify(style("iv-anim")));
      nn.check(style("iv-0").opacity === 0 && style("iv-list").opacity === 0, "list back at hidden");
      nn.check(JSON.stringify(delays(["iv-0", "iv-1", "iv-2"])) === "[0,0,0]", "no animate label to go back to: no orchestration (Motion's removed-value fallback): " + delays(["iv-0", "iv-1", "iv-2"]));
      nn.check(nn.text(byTestId("probe")) === "out:in", "useInView false again; once stays true: " + nn.text(byTestId("probe")));
      // A clipped box (visible: null) has no known distance from the viewport. All six remaining
      // targets need measuring until the four distant ones report their unclipped coordinates.
      var far = JSON.stringify({ connected: true, x: 0, y: 5000, width: 100, height: 40 });
      ["iv", "iv-anim", "iv-list", "probe"].forEach(function (id) { __test.setRect(byTestId(id).id, far); });
      var before = __test.rectsCalls();
      __webTest.emit("layout", "{}");
      nn.check(__test.rectsCalls() === before + 1 && __test.rectsLast() === 6,
        "one batch includes clipped targets until their distance is known (asked for " + __test.rectsLast() + ")");
      __webTest.emit("layout", "{}");
      nn.check(__test.rectsCalls() === before + 2 && __test.rectsLast() === 2,
        "without scroll only iv-half and reduced need another read (asked for " + __test.rectsLast() + ")");
    },
  },
  {
    name: "entrances: staggerDirection -1, stagger(from: center), when beforeChildren, nested, children mounted later",
    run: function () {
      nn.check(JSON.stringify(delays(["rev-0", "rev-1", "rev-2"])) === "[0.1,0.05,0]", "staggerDirection -1: " + delays(["rev-0", "rev-1", "rev-2"]));
      nn.check(JSON.stringify(delays(["ctr-0", "ctr-1", "ctr-2", "ctr-3", "ctr-4"])) === "[0.2,0.1,0,0.1,0.2]", "stagger(0.1, {from: center}): " + delays(["ctr-0", "ctr-1", "ctr-2", "ctr-3", "ctr-4"]));
      nn.check(near(timing("bef", "opacity").dur, 0.5) && JSON.stringify(delays(["bef-0", "bef-1"])) === "[0.5,0.6]", "beforeChildren: after the parent's 0.5 s: " + delays(["bef-0", "bef-1"]));
      nn.check(JSON.stringify(delays(["nest-a", "nest-b"])) === "[0,0.1]" && JSON.stringify(delays(["nest-a0", "nest-a1", "nest-b0"])) === "[0,0.05,0.1]",
        "nested: a group's delay forwarded to its own children: " + delays(["nest-a", "nest-b"]) + " / " + delays(["nest-a0", "nest-a1", "nest-b0"]));
      nn.check(JSON.stringify(delays(["late-0", "late-1"])) === "[0,0.1]", "stagger(0.1) as delayChildren: " + delays(["late-0", "late-1"]));
      tap("more");
      tap("close");
    },
  },
  {
    name: "a child mounted later enters with its stagger() delay; afterChildren: the parent after its children",
    run: function () {
      nn.check(style("late-2").opacity === 1 && JSON.stringify(delays(["late-2"])) === "[0.2]", "late child: index 2 of 3 (Motion's enteringChildren): " + JSON.stringify(style("late-2")));
      nn.check(JSON.stringify(delays(["aft-0", "aft-1"])) === "[0,0.1]" && style("aft-0").opacity === 0, "afterChildren: children first, staggered: " + delays(["aft-0", "aft-1"]));
      nn.check(style("aft").opacity === 0 && near(timing("aft", "opacity").delay, 0.4) && near(timing("aft", "opacity").dur, 0.2), "the parent after its children's 0.4 s: " + style("aft").transition);
      tap("ctl-start");
    },
  },
  {
    name: "animation controls: start(target) resolves after its animation; start(label) orchestrates; set at once",
    run: function () {
      nn.check(style("ctl").opacity === 1 && near(timing("ctl", "opacity").dur, 0.2), "start(target): " + JSON.stringify(style("ctl")));
      nn.check(log().indexOf("ctl-done") >= 0, "start's promise resolved: " + log());
      nn.check(style("ctl-0").opacity === 0, "a target is not a label: children stay hidden");
      tap("ctl-label");
    },
  },
  {
    name: "controls: a label",
    run: function () {
      nn.check(style("ctl-0").opacity === 1 && JSON.stringify(delays(["ctl-0", "ctl-1"])) === "[0.2,0.3]", "start(label): children staggered: " + delays(["ctl-0", "ctl-1"]));
      tap("ctl-set");
    },
  },
  {
    name: "controls: set",
    run: function () {
      nn.check(style("ctl").opacity === 0.5 && near(timing("ctl", "opacity").dur, 0), "set(): at once: " + JSON.stringify(style("ctl")));
      tap("words");
      nn.check(JSON.stringify(delays(["w0", "w1", "w2"])) === "[0,0.1,0.2]" && near(timing("w0", "opacity").dur, 0.5), "stagger(0.1) delays, written at once: " + delays(["w0", "w1", "w2"]) + " " + style("w0").transition);
      nn.check(style("w2").filter === undefined, "filter (not interpolated natively) waits for the element's delay: " + JSON.stringify(style("w2")));
    },
  },
  {
    name: "useAnimate: selector in scope with stagger(); the promise",
    run: function () {
      nn.check(["w0", "w1", "w2"].every(function (id) { return style(id).opacity === "1" && style(id).filter === "blur(0px)"; }), "spans at their targets: " + JSON.stringify(style("w2")));
      nn.check(log().indexOf("words-done") >= 0, "then() after 0.7 s: " + log());
      nn.check(!style("w0").transition, "transition restored when done: " + style("w0").transition);
      tap("seq");
      nn.check(near(timing("sa", "transform").dur, 0.2) && near(timing("sb", "opacity").dur, 0.3) && near(timing("sb", "opacity").delay, 0) && near(timing("sc", "transform").delay, 0.3),
        "sequence: a and b (at '<') start together, c after b (a native delay of 0.3 s): " + [style("sa").transition, style("sb").transition, JSON.stringify(style("sc"))]);
    },
  },
  {
    name: "sequence: segments one after another, `at: <`",
    run: function () {
      nn.check(style("sa").transform === "translateX(100px)" && style("sb").opacity === "0.5" && style("sc").transform === "scale(2)", "all at their targets: " + JSON.stringify([style("sa"), style("sb"), style("sc")]));
      nn.check(log().indexOf("seq-done") >= 0, "the sequence's promise: " + log());
      tap("kf-go");
    },
  },
  {
    name: "keyframes: segment by segment to the last",
    run: function () {
      nn.check(style("kf").opacity === "0.5" && log().indexOf("kf-done") >= 0, "[0, 1, 0.5]: " + JSON.stringify(style("kf")) + " " + log());
      tap("stop-go");
    },
  },
  {
    name: "stop(): the value where it is",
    run: function () {
      var o = parseFloat(style("stop").opacity);
      nn.check(o > 0.2 && o < 0.9 && log().indexOf("stopped:true") >= 0, "stopped mid-way (linear 1 s, ~0.4): " + JSON.stringify(style("stop")) + " " + log());
      nn.check(!timing("stop", "opacity"), "no running transition: " + style("stop").transition);
      tap("mi-go");
    },
  },
  {
    name: "a motion component's other transform keys are kept",
    run: function () {
      nn.check(/translateX\(50px\)/.test(style("mi").transform) && /scale\(2\)/.test(style("mi").transform), "x over the component's scale: " + style("mi").transform);
      tap("mv-go");
    },
  },
  {
    name: "motion values and numbers: frame by frame",
    run: function () {
      nn.check(log().indexOf("mv:100:true") >= 0 && nn.text(byTestId("mv")) === "100", "the value stepped up to 100 over frames: " + log() + " " + nn.text(byTestId("mv")));
      nn.check(log().indexOf("num:10") >= 0, "animate(0, 10, {onUpdate}) ends at 10: " + log());
    },
  },
];
