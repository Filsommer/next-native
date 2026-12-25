// The motion shim's drag (src/runtime/shims/motion.js → native's DOM/NNDrag, dom/NNDrag.kt) in JavaScriptCore: the
// `$drag` prop a drag component gives native (axis, its motion values' ids, constraints, elasticity, the release's
// inertia options, `live` when JS follows the moves), the `$mv` props of the elements whose style reads a value native
// can compute (the value, number maps of useTransform), Motion's drag styles, and native's drag events: start →
// whileDrag and onDragStart, end → onDragEnd with Motion's info and the value there, settle → the values shown and
// onDragTransitionEnd; useDragControls through the forms bridge.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function props(id) { return byTestId(id).props; }
function text(id) { var n = byTestId(id); return n.children.map(function (c) { return c.text || ""; }).join(""); }
function info(dy, vy) { return { point: { x: 0, y: dy }, delta: { x: 0, y: 1 }, offset: { x: 0, y: dy }, velocity: { x: 0, y: vy } }; }
function assign(a, b) { for (var k in b) a[k] = b[k]; return a; }

globalThis.__scenario = [
  {
    name: "mount: $drag (axis, values, constraints, elasticity, release), $mv on the photo and the backdrop, Motion's drag styles",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var p = props("photo"), d = p.$drag, mv = p.$mv;
      nn.check(d && d.a === "y" && d.x !== d.y && d.vy === 0 && d.e.join() === "0,0,0.1,1" && JSON.stringify(d.c) === "[null,null,0,0]",
        "the photo's $drag: " + JSON.stringify(d));
      nn.check(d.t.m === 1 && d.t.p === 0.8 && d.t.tc === 750 && d.t.k === 200 && d.t.d === 40 && d.t.rd === 1 && d.t.rs === 10 && !d.live,
        "Motion's release: " + JSON.stringify(d.t));
      nn.check(mv.y[0] === 0 && mv.y[1] === d.y && mv.y[2].length === 0 && mv.scale[0] === 1 && mv.scale[1] === d.y
        && JSON.stringify(mv.scale[2]) === "[[[0,400],[1,0.75]]]", "the photo's $mv: " + JSON.stringify(mv));
      var b = props("backdrop").$mv;
      nn.check(b && b.opacity[1] === d.y && JSON.stringify(b.opacity[2]) === "[[[0,300],[1,0]]]" && !props("backdrop").$drag, "the backdrop: " + JSON.stringify(b));
      nn.check(p.style.touchAction === "pan-x" && p.style.userSelect === "none" && p.draggable === false, "drag styles: " + JSON.stringify(p.style));
      var ev = p.$events || [];
      nn.check(ev.indexOf("onMotionDragStart") >= 0 && ev.indexOf("onMotionDragEnd") >= 0 && ev.indexOf("onMotionDragSettle") >= 0 && ev.indexOf("onMotionDrag") < 0,
        "native's events, no moves: " + ev.join());
      nn.check(props("puck").$drag.live === 1 && (props("puck").$events || []).indexOf("onMotionDrag") >= 0 && props("puck").style.touchAction === "pan-y",
        "onDrag: JS follows the moves (live)");
      nn.check(props("sheet").$drag.listen === 0 && props("sheet").$drag.snap === "xy", "dragListener false, dragSnapToOrigin");
      // Motion's useHTMLProps: the drag styles only for a drag the element's own touches start (a handle's sheet keeps
      // its touch-action: a Reorder row dragged by its grip still scrolls the page; reorder-drag-fix)
      var ss = props("sheet").style || {};
      nn.check(ss.touchAction === undefined && ss.userSelect === undefined && props("sheet").draggable === undefined, "dragListener false: no drag styles: " + JSON.stringify(ss));
      nn.check(props("ri-a").$drag.as === 1 && props("gi-a").$drag.a === "xy" && props("gi-a").$drag.as === 1 && !props("puck").$drag.as,
        "Reorder items auto-scroll (as), a grid's drag both axes: " + JSON.stringify(props("gi-a").$drag));
    },
  },
  {
    name: "native's drag: start → whileDrag + onDragStart; end → onDragEnd with Motion's info and y there; settle → shown",
    run: function () {
      var photo = byTestId("photo");
      dispatch(photo, "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      nn.check(text("log") === "start", "onDragStart: " + text("log"));
      nn.check(+props("photo").style.opacity === 0.9 || /0\.9/.test(JSON.stringify(props("photo").style)), "whileDrag: " + JSON.stringify(props("photo").style));
      dispatch(photo, "onMotionDragEnd", assign({ vx: 0, vy: 150 }, info(150, 420)));
      nn.check(text("log") === "start|end 150 420 150", "onDragEnd: offset, velocity, y.get(): " + text("log"));
      nn.check(!/0\.9/.test(String(props("photo").style.opacity)), "whileDrag ended");
      // a re-render while native drives the value (whileDrag ended) keeps showing the value from before the drag: the CSS
      // stays still under native's drawing until the settle
      nn.check(props("photo").$mv.y[0] === 0 && !/translateY\(150/.test(String(props("photo").style.transform)),
        "the photo re-rendered still shows y 0: " + JSON.stringify(props("photo").$mv.y) + " " + props("photo").style.transform);
      dispatch(photo, "onMotionDragSettle", { vx: 0, vy: 0 });
      nn.check(text("log") === "start|end 150 420 150|settle 0", "onDragTransitionEnd: " + text("log"));
      nn.check(props("photo").$mv.y[0] === 0 && props("photo").$mv.scale[0] === 1 && props("backdrop").$mv.opacity[0] === 1,
        "settled values shown: " + JSON.stringify(props("photo").$mv) + " " + JSON.stringify(props("backdrop").$mv));
    },
  },
  {
    name: "live: each move's values set and onDrag called; a listener hears them",
    run: function () {
      // (after the mount's effects: a listener added by useMotionValueEvent, a ref attached in the commit)
      nn.check(props("heard").$drag.live === 1, "a listener on the dragged value: live");
      nn.check(props("box").$drag.cr === byTestId("area").id && props("box").$drag.e.join() === "0,0,0,0" && props("box").$drag.t.m === 0
        && props("box").$drag.t.k === 600 && props("box").$drag.t.d === 1e7 && props("box").style.touchAction === "none",
        "a ref's box as constraints (after mount), dragElastic false, dragMomentum false, dragTransition: " + JSON.stringify(props("box").$drag));
      var puck = byTestId("puck");
      dispatch(puck, "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(0, 0)));
      dispatch(puck, "onMotionDrag", assign({ vx: 5, vy: 0 }, { point: { x: 5, y: 0 }, delta: { x: 5, y: 0 }, offset: { x: 5, y: 0 }, velocity: { x: 0, y: 0 } }));
      dispatch(puck, "onMotionDrag", { vx: 9, vy: 0 }); // a release frame: values only (no onDrag)
      nn.check(text("moves") === "5", "onDrag per move: " + text("moves"));
      var heard = byTestId("heard");
      dispatch(heard, "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(0, 0)));
      dispatch(heard, "onMotionDrag", assign({ vx: 0, vy: 33 }, info(33, 0)));
      nn.check(text("seen") === "33", "useMotionValueEvent hears the move: " + text("seen"));
    },
  },
  {
    name: "useDragControls: start from another element's pointerdown asks native (motionDrag start)",
    run: function () {
      var calls = [], prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) { calls.push([op, id, arg]); return ""; } });
      dispatch(byTestId("handle"), "onPointerDown", { clientX: 1, clientY: 1, buttons: 1 });
      globalThis.__nn = prev;
      calls = calls.filter(function (c) { return c[0] === "motionDrag"; });
      nn.check(calls.length === 1 && calls[0][0] === "motionDrag" && calls[0][1] === byTestId("sheet").id && JSON.parse(calls[0][2]).op === "start",
        "controls.start: " + JSON.stringify(calls));
    },
  },
  {
    name: "JS animating a released value takes it back (Motion: value.start stops the inertia): native's yield, its settle ignored",
    run: function () {
      var calls = [], prev = globalThis.__nn, fling = byTestId("fling");
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) { calls.push([op, id, arg]); return ""; } });
      dispatch(fling, "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      nn.check(calls.length === 0, "no yield while the finger drags: " + JSON.stringify(calls));
      dispatch(fling, "onMotionDragEnd", assign({ vx: 0, vy: 80 }, info(80, 300))); // onDragEnd: animate(fy, 0)
      globalThis.__nn = prev;
      calls = calls.filter(function (c) { return c[0] === "motionDrag"; });
      nn.check(calls.length === 1 && calls[0][1] === byTestId("fling").id && JSON.parse(calls[0][2]).op === "yield",
        "animate() of the released value asks native to stop its release (yield): " + JSON.stringify(calls));
    },
  },
  {
    name: "…JS's animation shows (to 0), a settle already on its way after it leaves JS's value",
    run: function () {
      nn.check(props("fling").$mv.y[0] === 0 && text("flung") === "back 0", "the card shows JS's animated value (0): " + JSON.stringify(props("fling").$mv.y) + " " + text("flung"));
      dispatch(byTestId("fling"), "onMotionDragSettle", { vx: 0, vy: 272 });
      nn.check(props("fling").$mv.y[0] === 0 && text("flung").indexOf("settle") < 0,
        "a settle after JS took the value back leaves JS's value, no onDragTransitionEnd (Motion's stopped inertia never resolves): " + JSON.stringify(props("fling").$mv.y) + " " + text("flung"));
    },
  },
  {
    name: "a release done at once (velocity 0) whose onDragEnd jumps the value: yield, then its instant settle still ends it with JS's value",
    run: function () {
      var calls = [], prev = globalThis.__nn, j = byTestId("jumper");
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) { calls.push([op, id, arg]); return ""; } });
      dispatch(j, "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(j, "onMotionDragEnd", assign({ vx: 0, vy: 80 }, info(80, 0))); // onDragEnd: jy.jump(0)
      globalThis.__nn = prev;
      calls = calls.filter(function (c) { return c[0] === "motionDrag"; });
      nn.check(calls.length === 1 && JSON.parse(calls[0][2]).op === "yield", "jump() of the released value: yield: " + JSON.stringify(calls));
      dispatch(byTestId("jumper"), "onMotionDragSettle", { vx: 0, vy: 80, instant: true });
      nn.check(props("jumper").$mv.y[0] === 0 && text("jumped") === "settle 0",
        "the instant settle calls onDragTransitionEnd and leaves JS's value (Chrome: 'settle y 0'): " + JSON.stringify(props("jumper").$mv.y) + " " + text("jumped"));
    },
  },
  {
    name: "set() in onDragEnd: a release done at once keeps it (Chrome: 'set y 0, settle y 0'; native's override ends by a yield), a moving one's settle overwrites it",
    run: function () {
      function drag(id, vy, settle) {
        var calls = [], prev = globalThis.__nn, yields = [];
        globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, n, arg) { calls.push([op, n, arg]); return ""; } });
        function count() { return calls.filter(function (c) { return c[0] === "motionDrag" && c[1] === byTestId(id).id && JSON.parse(c[2]).op === "yield"; }).length; }
        dispatch(byTestId(id), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
        dispatch(byTestId(id), "onMotionDragEnd", assign({ vx: 30, vy: 80 }, info(80, vy)));
        yields.push(count());
        dispatch(byTestId(id), "onMotionDragSettle", settle);
        yields.push(count());
        globalThis.__nn = prev;
        return yields.join();
      }
      var y = drag("setter", 0, { vx: 30, vy: 80, instant: true }), mv = props("setter").$mv;
      nn.check(text("setback") === "settle 30 0" && mv.y[0] === 0 && mv.x[0] === 30,
        "the instant settle keeps onDragEnd's y 0, shows the settled x: " + text("setback") + " " + JSON.stringify(mv));
      nn.check(y === "0,1", "native's override at y 80 ends with the render of 0: a yield at the settle: " + y);
      y = drag("setter", 300, { vx: 30, vy: 272 });
      nn.check(text("setback") === "settle 30 0|settle 30 272" && props("setter").$mv.y[0] === 272 && y === "0,0",
        "a moving release's settle overwrites set(): " + text("setback") + " " + JSON.stringify(props("setter").$mv.y) + " yields " + y);
      y = drag("ender", 0, { vx: 30, vy: 80, instant: true });
      nn.check(props("ender").$mv.y[0] === 0 && y === "0,1", "set() in onDragTransitionEnd: shown, native's override ended by a yield: " + JSON.stringify(props("ender").$mv.y) + " " + y);
      y = drag("jumper", 0, { vx: 30, vy: 80, instant: true });
      nn.check(y === "1,1", "jump(): the one yield of its take-back: " + y);
    },
  },
  {
    name: "a dragged axis its states animate too (a sheet's initial / animate y, useDragControls): native draws it from the state's value",
    run: function () {
      var p = props("csheet"), d = p.$drag, mv = p.$mv;
      nn.check(d && d.a === "y" && d.listen === 0 && d.vy === 0, "the sheet's $drag from the state's y: " + JSON.stringify(d));
      nn.check(mv && mv.y && mv.y[0] === 0 && mv.y[1] === d.y && mv.y[2].length === 0, "the sheet's $mv y (native draws the drag): " + JSON.stringify(mv));
      dispatch(byTestId("csheet"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("csheet"), "onMotionDragEnd", assign({ vx: 0, vy: 150 }, info(150, 900)));
      nn.check(text("ended") === "150 900", "onDragEnd: " + text("ended"));
      nn.check(props("csheet").$mv.y[0] === 0 && props("csheet").$drag.vy === 0, "mid-release: the state's value shown: " + JSON.stringify(props("csheet").$mv));
      dispatch(byTestId("csheet"), "onMotionDragSettle", { vx: 0, vy: 0 });
      nn.check(props("csheet").$mv.y[0] === 0 && props("csheet").$drag.vy === 0, "settled: " + JSON.stringify(props("csheet").$drag));
      // onDragEnd closes it while native's release plays: its exit starts from the dragged value (260, not the state's
      // 0) and the release stops (yield), as Motion's value.start does
      var calls = [], prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) { calls.push([op, id, arg]); return ""; } });
      dispatch(byTestId("csheet"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("csheet"), "onMotionDragEnd", assign({ vx: 0, vy: 260 }, info(260, 1200)));
      globalThis.__nn = prev;
      var x = byTestId("csheet").props, ys = calls.filter(function (c) { return c[0] === "motionDrag" && JSON.parse(c[2]).op === "yield"; });
      nn.check(text("ended") === "260 1200" && x.$drag.off === 1 && ys.length === 1 && ys[0][1] === byTestId("csheet").id && !(x.$mv && x.$mv.y),
        "exiting: the release yielded, y the exit's: " + JSON.stringify({ calls: calls, mv: x.$mv, drag: x.$drag }));
      var kf = (x.style && x.style.$keyframes) || "";
      nn.check(kf.indexOf("translateY(260px)") >= 0 && kf.indexOf("translateY(100%)") >= 0 && /^nn\S+ /.test(x.style.animation || ""),
        "a binary whose yield answers nothing: the exit animates from the value at the lift, 260 px, to 100%: " + JSON.stringify(x.style));
      dispatch(byTestId("reopen-csheet"), "onClick"); // (its entrance ends with the frames before the next case)
    },
  },
  {
    name: "…native's yield answers where it stopped the release: the exit starts there (the release moved after the lift)",
    run: function () {
      var yid = props("csheet").$drag.y, calls = [], prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) {
        calls.push([op, id, arg]);
        return op === "motionDrag" && JSON.parse(arg).op === "yield" ? '{"' + yid + '":231.5}' : "";
      } });
      dispatch(byTestId("csheet"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("csheet"), "onMotionDragEnd", assign({ vx: 0, vy: 260 }, info(260, 1200)));
      globalThis.__nn = prev;
      var kf = (byTestId("csheet").props.style || {}).$keyframes || "";
      nn.check(kf.indexOf("translateY(231.5px)") >= 0 && kf.indexOf("translateY(100%)") >= 0, "the exit from native's 231.5 px: " + kf.slice(0, 300) + " " + JSON.stringify(calls));
      globalThis.__srjStill = kf;
      dispatch(byTestId("reopen-csheet"), "onClick");
    },
  },
  {
    name: "…and the velocity there (sheet-release-jump): the exit's spring starts with it, as Motion's from the value's; native's release waits for onDragEnd (w)",
    run: function () {
      var d = props("csheet").$drag, yid = d.y, prev = globalThis.__nn;
      nn.check(d.w === 1 && props("free").$drag.w === undefined && props("jumper").$drag.w === 1,
        "w: the release waits at the lift for a drag with onDragEnd only: " + JSON.stringify([d.w, props("free").$drag.w, props("jumper").$drag.w]));
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, id, arg) {
        if (op === "rect") return '{"offsetHeight":600,"height":600}'; // (the exit's 100%: 600 px)
        return op === "motionDrag" && JSON.parse(arg).op === "yield" ? '{"' + yid + '":231.5,"v' + yid + '":1500}' : "";
      } });
      dispatch(byTestId("csheet"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("csheet"), "onMotionDragEnd", assign({ vx: 0, vy: 260 }, info(260, 1500)));
      globalThis.__nn = prev;
      var kf = (byTestId("csheet").props.style || {}).$keyframes || "", still = globalThis.__srjStill || "";
      // the spring's easing (linear(0, p1, …)): its first step is larger with the velocity, and shorter
      function first(k) { var m = /linear\(0, ([\d.]+)/.exec(k); return m ? +m[1] : NaN; }
      nn.check(kf.indexOf("translateY(231.5px)") >= 0 && first(kf) > first(still) * 1.5,
        "the exit from 231.5 px at 1500 px/s: first eased step " + first(kf) + " vs " + first(still) + " at rest: " + kf.slice(0, 400));
      dispatch(byTestId("reopen-csheet"), "onClick");
    },
  },
  {
    name: "one value per axis (Motion): a second drag of a card whose entrance animates y starts where the first left it (Chrome: +100, then +160)",
    run: function () {
      var p = props("free");
      nn.check(p.$mv && p.$mv.y && p.$mv.y[0] === 0 && p.$drag.vy === 0, "at rest: " + JSON.stringify([p.$mv, p.$drag && p.$drag.vy]));
      dispatch(byTestId("free"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("free"), "onMotionDragEnd", assign({ vx: 0, vy: 100 }, info(100, 0)));
      dispatch(byTestId("free"), "onMotionDragSettle", { vx: 0, vy: 100, instant: true });
      p = props("free");
      // shown where the drag left it (native's override ends: $mv shows what it settled), at once (no transition from 0)
      nn.check(p.$mv.y[0] === 100 && p.$drag.vy === 100 && /translateY\(100px\)/.test(String(p.style.transform))
        && !/transform (?!0s)/.test(String(p.style.transition || "")) && !p.style.animation,
        "after drag 1, y 100 shown and dragged from: " + JSON.stringify([p.$mv.y, p.$drag.vy, p.style]));
      dispatch(byTestId("free"), "onMotionDragStart", assign({ vx: 0, vy: 100 }, info(4, 0)));
      dispatch(byTestId("free"), "onMotionDragEnd", assign({ vx: 0, vy: 160 }, info(60, 0)));
      dispatch(byTestId("free"), "onMotionDragSettle", { vx: 0, vy: 160, instant: true });
      p = props("free");
      nn.check(p.$mv.y[0] === 160 && p.$drag.vy === 160 && /translateY\(160px\)/.test(String(p.style.transform)), "after drag 2: " + JSON.stringify([p.$mv.y, p.$drag.vy, p.style.transform]));
    },
  },
  {
    name: "…a state animating the axis after a settled drag starts from the dragged value and ends at the state's (Chrome: +100 -> +200 -> 0)",
    run: function () {
      dispatch(byTestId("tog"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("tog"), "onMotionDragEnd", assign({ vx: 0, vy: 100 }, info(100, 0)));
      dispatch(byTestId("tog"), "onMotionDragSettle", { vx: 0, vy: 100, instant: true });
      var p = props("tog");
      nn.check(p.$mv.y[0] === 100 && /translateY\(100px\)/.test(String(p.style.transform)), "after the drag: " + JSON.stringify([p.$mv.y, p.style.transform]));
      dispatch(byTestId("tog-btn"), "onClick");
      p = props("tog");
      // the CSS was at 100 px: its transition to 200 starts there; native's override ended with the settle ($mv = settled)
      nn.check(p.$mv.y[0] === 200 && p.$drag.vy === 200 && /translateY\(200px\)/.test(String(p.style.transform))
        && /transform 0\.6s linear/.test(String(p.style.transition)), "toggle on: to 200 from the shown 100: " + JSON.stringify([p.$mv.y, p.$drag.vy, p.style]));
      dispatch(byTestId("tog-btn"), "onClick");
      p = props("tog");
      nn.check(p.$mv.y[0] === 0 && p.$drag.vy === 0 && !/translateY\((?!0)/.test(String(p.style.transform || "")), "toggle off: at the state's 0: " + JSON.stringify([p.$mv.y, p.style]));
      // back to the target the drag settled under: the drag's value does not come back (Motion animated it away)
      dispatch(byTestId("tog-btn"), "onClick"); dispatch(byTestId("tog-btn"), "onClick");
      nn.check(props("tog").$mv.y[0] === 0, "still 0: " + JSON.stringify(props("tog").$mv.y));
    },
  },
  {
    name: "…a % rest value (a sheet's animate y \"0%\") is dragged: its px of the box (Motion's drag start), and native draws it",
    run: function () {
      var p = props("pct");
      nn.check(p.$mv && p.$mv.y && p.$mv.y[0] === 0 && p.$mv.y[1] === p.$drag.y && p.$drag.vy === 0, "the sheet at 0%: " + JSON.stringify([p.$mv, p.$drag]));
      dispatch(byTestId("pct"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("pct"), "onMotionDragEnd", assign({ vx: 0, vy: 160 }, info(160, 0)));
      dispatch(byTestId("pct"), "onMotionDragSettle", { vx: 0, vy: 0 });
      p = props("pct");
      nn.check(p.$mv.y[0] === 0 && p.$drag.vy === 0, "settled back at its constraint 0: " + JSON.stringify([p.$mv.y, p.$drag.vy]));
    },
  },
  {
    name: "Reorder: an item drags along its group's axis back to its slot (JS follows the moves); past a neighbour's centre it moves (Motion's checkReorder)",
    run: function () {
      var d = props("ri-a").$drag;
      nn.check(d && d.a === "y" && d.snap === "xy" && d.live, "the item's $drag: " + JSON.stringify(d));
      var prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, n, arg) {
        if (op !== "rect") return "";
        var node = nn.find(-1, function (x) { return x.id === n; }), i = text("order").indexOf(node.props["data-testid"].slice(3));
        // (y: the transformed box, as Android's getBoundingClientRect: the dragged item's own translation in it)
        return JSON.stringify({ connected: true, x: 0, y: i * 50 + (n === byTestId("ri-a").id ? 40 : 0), width: 100, height: 50, offsetLeft: 0, offsetTop: i * 50 });
      } });
      dispatch(byTestId("ri-a"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 20 }, info(20, 300)));
      nn.check(text("order") === "abc", "20 px down: not past b's centre: " + text("order"));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 30 }, info(30, 300)));
      nn.check(text("order") === "bac", "30 px down: its bottom (80) past b's centre (75): " + text("order"));
      // native moved the drag's origin with its layout (50 down): its value is now 30 - 50
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: -15 }, info(35, -300)));
      nn.check(text("order") === "bac", "a little up: its top (35) not past b's centre (25): " + text("order"));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: -30 }, info(20, -300)));
      nn.check(text("order") === "abc", "up past b's centre: first again: " + text("order"));
      globalThis.__nn = prev;
      dispatch(byTestId("ri-a"), "onMotionDragEnd", assign({ vx: 0, vy: -30 }, info(20, 0)));
      dispatch(byTestId("ri-a"), "onMotionDragSettle", { vx: 0, vy: 0 });
      nn.check(props("ri-a").$mv.y[0] === 0, "settled in its slot: " + JSON.stringify(props("ri-a").$mv.y));
    },
  },
  {
    name: "Reorder: a move whose value predates the re-layout (Android: the event left native before its layout moved) does not move the item again",
    run: function () {
      var prev = globalThis.__nn, rects = 0;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, n) {
        if (op !== "rect") return "";
        rects++;
        var node = nn.find(-1, function (x) { return x.id === n; }), i = text("order").indexOf(node.props["data-testid"].slice(3));
        return JSON.stringify({ connected: true, x: 0, y: i * 50, width: 100, height: 50, offsetLeft: 0, offsetTop: i * 50 });
      } });
      dispatch(byTestId("ri-a"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(4, 0)));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 30 }, info(34, 300)));
      nn.check(text("order") === "bac", "30 px down: one place: " + text("order"));
      rects = 0;
      // the next moves were sent before native rebased the value (30 -> -20): 32 and 34 against the new boxes
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 32 }, info(36, 300)));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 34 }, info(38, 300)));
      nn.check(text("order") === "bac", "34 px down in all: still one place: " + text("order"));
      // rebased: 40 px down in all (-10 from its new slot), then past c's centre (125): 81 px down, its bottom at 131
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: -10 }, info(44, 300)));
      nn.check(text("order") === "bac", "40 px down: " + text("order"));
      // the item and the neighbour it heads to (MAIN measured every item each move: 40 ms a frame on a 100-row list),
      // once after the re-order's render: the next moves reuse them (reorder-followups: 2 a move before)
      nn.check(rects === 2, "three moves after a render measure 2 boxes in all: " + rects);
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: 31 }, info(85, 300)));
      nn.check(text("order") === "bca", "81 px down: two places: " + text("order"));
      globalThis.__nn = prev;
      dispatch(byTestId("ri-a"), "onMotionDragEnd", assign({ vx: 0, vy: 31 }, info(85, 0)));
      dispatch(byTestId("ri-a"), "onMotionDragSettle", { vx: 0, vy: 0 });
    },
  },
  {
    name: "Reorder: a start that came late (its value before the first move, its offset after it) still moves the item at the crossing",
    run: function () {
      var prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, n) {
        if (op !== "rect") return "";
        var node = nn.find(-1, function (x) { return x.id === n; }), i = text("order").indexOf(node.props["data-testid"].slice(3));
        return JSON.stringify({ connected: true, x: 0, y: i * 50, width: 100, height: 50, offsetLeft: 0, offsetTop: i * 50 });
      } });
      nn.check(text("order") === "bca", "a is third: " + text("order"));
      // native's start: the values before its first move (0), the finger already 30 px up; then that move's values
      dispatch(byTestId("ri-a"), "onMotionDragStart", assign({ vx: 0, vy: 0 }, info(-30, 0)));
      dispatch(byTestId("ri-a"), "onMotionDrag", assign({ vx: 0, vy: -30 }, info(-30, -300)));
      nn.check(text("order") === "bac", "30 px up: its top (70) past c's centre (75): " + text("order"));
      globalThis.__nn = prev;
      dispatch(byTestId("ri-a"), "onMotionDragEnd", assign({ vx: 0, vy: -30 }, info(-30, 0)));
      dispatch(byTestId("ri-a"), "onMotionDragSettle", { vx: 0, vy: 0 });
    },
  },
  {
    name: "Reorder axis xy (a grid, Motion 15's checkReorder): to the slot nearest the item's centre on its line, then to the nearest line",
    run: function () {
      var prev = globalThis.__nn;
      globalThis.__nn = assign(assign({}, prev || {}), { formOp: function (op, n) {
        if (op !== "rect") return "";
        var node = nn.find(-1, function (x) { return x.id === n; }), i = text("cells").indexOf(node.props["data-testid"].slice(3));
        return JSON.stringify({ connected: true, x: (i % 2) * 50, y: Math.floor(i / 2) * 50, width: 50, height: 50, offsetLeft: (i % 2) * 50, offsetTop: Math.floor(i / 2) * 50 });
      } });
      function move(id, dx, dy, vx, vy) { // the finger's offset, the values (rebased by native after a re-layout)
        return dispatch(byTestId(id), "onMotionDrag", { vx: vx === undefined ? dx : vx, vy: vy === undefined ? dy : vy, point: { x: dx, y: dy },
          delta: { x: 1, y: 1 }, offset: { x: dx, y: dy }, velocity: { x: 0, y: 0 } });
      }
      dispatch(byTestId("gi-a"), "onMotionDragStart", { vx: 0, vy: 0, point: { x: 0, y: 0 }, delta: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } });
      move("gi-a", 20, 0);
      nn.check(text("cells") === "abcd", "20 px right: its centre (45) still in its own box: " + text("cells"));
      move("gi-a", 30, 0);
      nn.check(text("cells") === "bacd", "30 px right (no velocity needed on xy): into b's box: " + text("cells"));
      // native rebased its value (a is now at x 50): the finger 30 px right then 60 down: centre (55, 85) on the second line
      move("gi-a", 30, 60, -20, 60);
      nn.check(text("cells") === "bcad", "down to the second line, left of d's centre: " + text("cells"));
      globalThis.__nn = prev;
      dispatch(byTestId("gi-a"), "onMotionDragEnd", { vx: 0, vy: 0, point: { x: 0, y: 0 }, delta: { x: 0, y: 0 }, offset: { x: 30, y: 60 }, velocity: { x: 0, y: 0 } });
      dispatch(byTestId("gi-a"), "onMotionDragSettle", { vx: 0, vy: 0 });
    },
  },
];
