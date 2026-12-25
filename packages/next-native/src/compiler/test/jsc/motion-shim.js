// The motion shim's presses and AnimatePresence exits (src/runtime/shims/motion.js) in JavaScriptCore, driven the way
// native drives them: pointer events of a touch (or a mouse's pointerenter/leave), focus/blur, and `animationsEnd` once
// an exit's transitions ended (DOM/NNLayoutAnimations).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function style(id) { var n = byTestId(id); return (n && n.props.style) || {}; }
function log() { return nn.text(byTestId("log")); }
function waits(id) { var n = byTestId(id); return !!n && (n.props.$events || []).indexOf("onAnimationsEnd") >= 0; }

globalThis.__scenario = [
  {
    name: "mount: entrances done, list children without their entrance (AnimatePresence initial={false})",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
    },
  },
  {
    name: "whileTap: down → the press state with its transition, up → back with the component's; callbacks",
    run: function () {
      var s = style("tap");
      nn.check(!s.transform || s.transform === "scale(1)", "at rest: " + JSON.stringify(s));
      dispatch(byTestId("tap"), "onPointerDown", { clientX: 5, clientY: 5, buttons: 1 });
      s = style("tap");
      nn.check(s.transform === "scale(0.95)" && s.opacity === 0.8, "pressed: " + JSON.stringify(s));
      nn.check(/transform 0.1s cubic-bezier\(0, 0, 0.58, 1\) 0s/.test(s.transition) && /opacity 0.1s/.test(s.transition), "the press's own transition: " + s.transition);
      nn.check(log() === "own-down,start", "the element's own onPointerDown, then onTapStart: " + log());
      dispatch(byTestId("tap"), "onPointerUp", { clientX: 5, clientY: 5 });
      s = style("tap");
      nn.check(s.transform === "scale(1)" && s.opacity === undefined, "released: back to rest (opacity: the stylesheet's): " + JSON.stringify(s));
      nn.check(/transform 0.2s/.test(s.transition) && /opacity 0.2s/.test(s.transition), "back with the component's transition: " + s.transition);
      nn.check(log() === "own-down,start,tap", "onTap: " + log());
      dispatch(byTestId("tap"), "onPointerDown", {});
      dispatch(byTestId("tap"), "onPointerCancel", {});
      nn.check(style("tap").transform === "scale(1)" && log() === "own-down,start,tap,own-down,start,cancel", "a scroll cancels: onTapCancel: " + log());
    },
  },
  {
    name: "a release's transform timing is the key that moves (the scale), not a base y that stays; removed keys: initial's transition",
    run: function () {
      dispatch(byTestId("tap-y"), "onPointerDown", {});
      nn.check(style("tap-y").transform === "translateY(0px) scale(0.9)" || /scale\(0.9\)/.test(style("tap-y").transform), "pressed: " + JSON.stringify(style("tap-y")));
      var pressed = style("tap-y").transition;
      nn.check(/^transform 0.\d+s linear\(/.test(pressed), "pressed: the scale's default spring: " + pressed);
      dispatch(byTestId("tap-y"), "onPointerUp", {});
      var s = style("tap-y");
      nn.check(!/scale\(0.9\)/.test(s.transform), "released: " + JSON.stringify(s));
      nn.check(s.transition === pressed, "released: Motion's default scale spring as for the press (not the y's 1s): " + s.transition + " vs " + pressed);
      dispatch(byTestId("tap-init"), "onPointerDown", {});
      dispatch(byTestId("tap-init"), "onPointerUp", {});
      nn.check(/transform 0.4s cubic-bezier\(0, 0, 0.58, 1\) 0s/.test(style("tap-init").transition), "a removed scale goes back with initial's transition: " + style("tap-init").transition);
    },
  },
  {
    name: "variant labels: a child with variants follows its parent's whileTap",
    run: function () {
      nn.check(style("parent").transform === "scale(1)" && style("child").opacity === 1, "rest: " + JSON.stringify([style("parent"), style("child")]));
      dispatch(byTestId("parent"), "onPointerDown", {});
      nn.check(style("parent").transform === "scale(0.9)" && style("child").opacity === 0.5, "pressed: " + JSON.stringify([style("parent"), style("child")]));
      nn.check(/opacity 0.3s cubic-bezier\(0.25, 0.1, 0.35, 1\)/.test(style("child").transition), "Motion's default ease: " + style("child").transition);
      dispatch(byTestId("parent"), "onPointerUp", {});
      nn.check(style("parent").transform === "scale(1)" && style("child").opacity === 1, "released");
    },
  },
  {
    name: "whileFocus on the element's own focus; whileHover for a mouse only",
    run: function () {
      dispatch(byTestId("field"), "onFocus", {});
      nn.check(style("field").transform === "scale(1.05)", "focused: " + JSON.stringify(style("field")));
      dispatch(byTestId("field"), "onBlur", {});
      nn.check(style("field").transform === "scale(1)", "blurred");
      dispatch(byTestId("field"), "onPointerEnter", {});
      nn.check(style("field").opacity === undefined, "a touch's pointerenter: no hover");
      dispatch(byTestId("field"), "onPointerEnter", { pointerType: "mouse" });
      nn.check(style("field").opacity === 0.9, "a mouse: hovered: " + JSON.stringify(style("field")));
      dispatch(byTestId("field"), "onPointerLeave", { pointerType: "mouse" });
      nn.check(style("field").opacity === undefined, "left");
    },
  },
  {
    name: "a list item leaves: kept at its place at `exit` with the exit's transition until animationsEnd",
    run: function () {
      nn.check(style("item-2").opacity === 1 && style("item-2").transform === "translateX(0px)", "no entrance under initial={false}: " + JSON.stringify(style("item-2")));
      nn.tap(byTestId("item-2"));
      var s = style("item-2");
      nn.check(s.opacity === 0 && s.transform === "translateX(-40px)", "exiting at exit: " + JSON.stringify(s));
      nn.check(/opacity 0.25s cubic-bezier\(0.42, 0, 1, 1\) 0s/.test(s.transition), "the exit's transition: " + s.transition);
      nn.check(waits("item-2"), "waits for native's animationsEnd");
      var ul = nn.find(-1, function (n) { return n.tag === "ul"; });
      nn.check(ul.children.map(function (c) { return c.props["data-testid"]; }).join() === "item-1,item-2,item-3", "at its place");
      dispatch(byTestId("item-2"), "onAnimationsEnd");
      nn.check(!byTestId("item-2") && log().indexOf("list-done") >= 0, "gone; onExitComplete: " + log());
    },
  },
  {
    name: "two leave at once: each waits for its own exit",
    run: function () {
      nn.tap(byTestId("item-3"));
      nn.check(waits("item-3"), "leaving");
      nn.tap(byTestId("item-1"));
      nn.check(byTestId("item-1") && waits("item-1"), "item 1 leaving too");
      dispatch(byTestId("item-1"), "onAnimationsEnd");
      dispatch(byTestId("item-3"), "onAnimationsEnd");
      nn.check(!byTestId("item-1") && !byTestId("item-3"), "both gone");
    },
  },
  {
    name: "mode wait: the next child enters once the leaving one's exit ended",
    run: function () {
      nn.tap(byTestId("page-a"));
      nn.check(byTestId("page-a") && !byTestId("page-b"), "a leaves alone");
      nn.check(style("page-a").opacity === 0 && waits("page-a"), "a at exit: " + JSON.stringify(style("page-a")));
      dispatch(byTestId("page-a"), "onAnimationsEnd");
      nn.check(!byTestId("page-a") && byTestId("page-b"), "b mounted after a's exit");
    },
  },
  {
    name: "after its first frames b is at animate (its entrance ran)",
    run: function () { nn.check(style("page-b").opacity === 1, "b entered: " + JSON.stringify(style("page-b"))); },
  },
  {
    name: "a modal: backdrop and dialog exit together; removed when both ended",
    run: function () {
      nn.tap(byTestId("dialog"));
      nn.check(style("backdrop").opacity === 0 && style("dialog").transform === "scale(0.9)" && style("dialog").opacity === 0, "both at exit");
      dispatch(byTestId("dialog"), "onAnimationsEnd");
      nn.check(byTestId("backdrop"), "the backdrop's exit still runs");
      dispatch(byTestId("backdrop"), "onAnimationsEnd");
      nn.check(!byTestId("backdrop"), "gone");
    },
  },
  {
    name: "popLayout: a leaving toast is taken out of the layout at its last place",
    run: function () {
      nn.tap(byTestId("toast-1"));
      var s = style("toast-1");
      nn.check(s.position === "absolute" && typeof s.top === "number" && typeof s.width === "number" && s.opacity === 0, "popped: " + JSON.stringify(s));
      nn.check(/transform 0.2s cubic-bezier\(0, 0, 0.58, 1\)/.test(s.transition), "the transform's timing is the exit's (its scale), not the base's y spring: " + s.transition);
      dispatch(byTestId("toast-1"), "onAnimationsEnd");
      nn.check(!byTestId("toast-1") && byTestId("toast-2"), "gone");
    },
  },
  {
    name: "nested presence: propagate exits, others do not; AnimatePresence's custom; usePresence; no animatable exit: at once",
    run: function () {
      nn.check(byTestId("custom").props["data-present"] === "true", "present");
      nn.tap(byTestId("outer"));
      nn.check(style("inner").transform === "translateX(100px)", "propagate: the nested AnimatePresence's child exits too: " + JSON.stringify(style("inner")));
      nn.check(style("unpropagated").opacity === undefined && !waits("unpropagated"), "a nested AnimatePresence without propagate: no exit");
      nn.check(style("sliding").transform === "translateX(-50px)", "exit variant of custom: " + JSON.stringify(style("sliding")));
      nn.check(byTestId("custom").props["data-present"] === "false", "useIsPresent false");
      dispatch(byTestId("outer"), "onAnimationsEnd");
      dispatch(byTestId("sliding"), "onAnimationsEnd");
      dispatch(byTestId("inner"), "onAnimationsEnd");
      nn.check(byTestId("outer"), "waits for usePresence's safeToRemove");
      nn.tap(byTestId("custom"));
    },
  },
  {
    name: "…then gone; an exit native does not interpolate (filter) did not wait",
    run: function () {
      nn.check(!byTestId("outer"), "gone");
      nn.check(!byTestId("config"), "the filter exit: removed without waiting");
      // window-scroll: useScroll() follows the page (harness: a 2222 px scroll range in a 778 px viewport); the target
      // (__test.setRect: 100 px tall, at 1500 of the page) between ["start end", "end start"]
      // native draws the scroll's values (motion-scroll-ui-thread): the CSS shows their identity, `$mv` their sources
      nn.check(/translateY\(0px\) scaleX\(1\)/.test(style("progress").transform || "") && byTestId("progress").props.$mv.scaleX[0] === 1,
        "useScroll at the top: identity in the CSS: " + style("progress").transform);
      __test.setRect(0, JSON.stringify({ connected: true, x: 0, y: 1500 - 1111, width: 100, height: 100, offsetTop: 1500, clientHeight: 100 }));
      __test.setPage(JSON.stringify({ y: 1111 }));
      __webTest.emit("scroll", "{}");
    },
  },
  {
    name: "useScroll: scrollY and scrollYProgress follow the page's scroll events in JS; native draws the elements",
    run: function () {
      // native draws them from the scroll (motion-scroll-ui-thread): the elements are not rendered again per scroll
      var mv = byTestId("progress").props.$mv;
      nn.check(mv && mv.scaleX[3].c === 0 && mv.scaleX[3].p === 1 && mv.y[3].c === 0 && !mv.y[3].p, "the sources: " + JSON.stringify(mv));
      nn.check(/translateY\(0px\) scaleX\(1\)/.test(style("progress").transform || ""), "not rendered per scroll: " + style("progress").transform);
      var t = nn.text(byTestId("scroll-read"));
      nn.check(t === "1111 0.5", "scrollY 1111, progress 0.5 of 2222 (JS's listeners): " + t);
      // the target's top at 1500 of the page: "start end" at 1500 − 778 = 722, "end start" at 1600 → (1111 − 722) / 878
      var o = +nn.text(byTestId("through-read"));
      nn.check(Math.abs(o - (1111 - 722) / 878) < 1e-6, "a target's progress between its offsets: " + o);
    },
  },
  {
    name: "Motion 15 exposes live scroll lengths from the first render",
    run() {
      const { first, x, y } = globalThis.lengths;
      nn.check(first.join() === "0,0", "initial motion values: " + first);
      nn.check(x?.get() === 0 && y?.get() === 2222, "mounted ranges");
      globalThis.changes = [];
      y?.on("change", (v) => globalThis.changes.push(v));
      __test.setPage(JSON.stringify({ y: 120, maxX: 120, maxY: 450 }));
      __webTest.emit("scroll", "{}");
    },
  },
  {
    name: "scroll remeasures both axes",
    run() {
      const { x, y } = globalThis.lengths;
      nn.check(x?.get() === 120 && y?.get() === 450, "ranges on scroll");
      __test.setPage(JSON.stringify({ maxX: 42, maxY: 0 }));
      window.dispatchEvent(new Event("resize"));
    },
  },
  {
    name: "resize notifies subscribers even without scrolling",
    run() {
      const { x } = globalThis.lengths;
      nn.check(x?.get() === 42 && changes.join() === "450,0", "ranges on resize: " + changes);
    },
  },
];
