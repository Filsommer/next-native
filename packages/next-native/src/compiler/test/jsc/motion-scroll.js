// The motion shim's useScroll graphs (src/runtime/shims/motion.js → native's DOM/NNMotionScroll, dom/NNMotionScroll.kt)
// in JavaScriptCore: once the refs are attached, each element whose style reads a useScroll value (useTransform number
// maps of it, chained, clamp / ease options, useSpring) gets a `$mv` entry with the value's source (container id or 0,
// axis, progress, target id, Motion's offset points as [fraction, px] edges) and shows the key's identity in its CSS;
// a scroll re-renders none of them (native draws), JS listeners still hear it; a function transform and a key a state
// animates stay JS's (re-rendered per scroll / the state's CSS). String units with one unit across the range (%, px,
// vw, vh; deg / turn for rotate) and rotate are native's (`u` on the step), mixed units JS's, mixed as Motion's.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function mv(id) { return byTestId(id).props.$mv || {}; }
function style(id) { return byTestId(id).props.style || {}; }
function J(v) { return JSON.stringify(v); }

globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, LAB, "default", "{}"); } },
  {
    name: "after the effects (refs attached): the page's values (offset, progress), a map, a spring step; identity in the CSS",
    run: function () {
      var hero = mv("hero").y, header = mv("header").opacity, bar = mv("bar").scaleX;
      nn.check(hero && hero[0] === 0 && J(hero[2]) === "[[[0,1],[0,-100]]]" && hero[3].c === 0 && hero[3].a === "y" && hero[3].p === 1
        && J(hero[3].o) === "[[[0,0],[0,0]],[[1,0],[1,0]]]", "the hero: progress of the page, mapped: " + J(hero));
      nn.check(header && header[0] === 1 && J(header[2]) === "[[[0,200],[1,0]]]" && header[3].c === 0 && !header[3].p, "the header: scrollY mapped: " + J(header));
      nn.check(bar && bar[0] === 1 && bar[2].length === 1 && J(bar[2][0].s.slice(1)) === "[300,30,1,0.001,0.01]" && bar[3].p === 1,
        "the bar: a spring of the progress: " + J(bar));
      nn.check(/translateY\(0px\)/.test(style("hero").transform) && /scaleX\(1\)/.test(style("bar").transform) && +style("header").opacity === 1,
        "identity in the CSS: " + style("hero").transform + " / " + style("bar").transform + " / " + style("header").opacity);
      nn.check(style("bar").transformOrigin === "0% 50%", "Motion's originX 0: the transform-origin: " + style("bar").transformOrigin);
      nn.check(!mv("spin").rotate && mv("spin").y, "a function transform stays JS's (no $mv rotate), its y is native's: " + J(mv("spin")));
      nn.check(!byTestId("stated").props.$mv, "a key a state animates stays the state's: " + J(byTestId("stated").props.$mv));
    },
  },
  {
    name: "a target's points, an eased unclamped map, a descending chained map; a container's scroll",
    run: function () {
      var card = mv("card"), y = card.y, s = card.scale, cardId = byTestId("card").id;
      nn.check(y && y[3].t === cardId && J(y[3].o) === "[[[0,0],[1,0]],[[0.5,0],[0.5,0]],[[0.5,0],[0.5,0]]]",
        "the card's source: its id and three points (start end, center center, 0.5): " + J(y && y[3]));
      nn.check(y[2].length === 1 && y[2][0][2].c === 0 && y[2][0][2].e.length === 1 && y[2][0][2].e[0].length === 33
        && Math.abs(y[2][0][2].e[0][16] - 0.75) < 1e-6, "clamp false and the ease sampled at 33 points: " + J(y[2][0][2]).slice(0, 80));
      nn.check(J(s[2]) === "[[[0,1],[1,0]],[[0,1],[1,0.9]]]", "a descending map reversed, chained: " + J(s[2]));
      var x = mv("mover").x;
      nn.check(x && x[3].c === byTestId("box").id && !x[3].p && J(x[2]) === "[[[0,300],[0,120]]]", "a container's scrollY: " + J(x));
    },
  },
  {
    name: "string units and rotate (motion-scroll-units-rotate): one unit across the range is native's, mixed ones JS's",
    run: function () {
      var pct = mv("pct").y, vh = mv("vh").y, into = mv("into").x, badge = mv("badge"), turn = mv("turn").rotate;
      nn.check(pct && pct[0] === 0 && J(pct[2]) === '[[[0,1000],[0,-50],{"u":"%"}]]' && pct[3].c === 0, "a % y: numbers + its unit: " + J(pct));
      nn.check(vh && J(vh[2]) === '[[[0,1000],[0,20],{"u":"vh"}]]', "a vh y: " + J(vh));
      nn.check(into && J(into[2]) === '[[[0,1000],[0,50],{"u":"%"}]]', "px → %: the end stop's unit (Motion's template), native's: " + J(into));
      nn.check(!mv("mixed").x, "% then px across the range stays JS's: " + J(mv("mixed")));
      nn.check(badge.rotate && badge.rotate[0] === 0 && J(badge.rotate[2]) === "[[[0,1],[0,360]]]" && badge.rotate[3].p === 1 && badge.scale,
        "a rotating badge (degrees) and its scale: " + J(badge));
      nn.check(turn && J(turn[2]) === '[[[0,1000],[0,180],{"u":"deg"}]]', "turn as degrees: " + J(turn));
      nn.check(!mv("odd").y, "deg for y (no such translate) stays JS's: " + J(mv("odd")));
      var tilt = mv("tilt");
      nn.check(tilt.rotate && tilt.rotate.length === 3 && tilt.rotate[1] === tilt.x[1] && J(tilt.rotate[2]) === "[[[-200,200],[-30,30]]]",
        "a drag's rotate (no scroll source): drawn with the drag: " + J(tilt));
      // the shown value in the step's numbers (degrees), not the turn string's number (MAIN: 0.05 for 18 deg, so native
      // never ended a drag's override at rest: skeptic §3.1)
      var tt = mv("turn-tilt");
      nn.check(tt.rotate && Math.abs(tt.rotate[0] - 18) < 1e-9 && tt.x && tt.x[0] === 100 && J(tt.rotate[2]) === '[[[-200,200],[-36,36],{"u":"deg"}]]',
        "a turn rotate of a drag resting at x 100: shown 18 deg: " + J(tt));
      nn.check(/translateY\(0px\)/.test(style("pct").transform) && /rotate\(0deg\)/.test(style("badge").transform) && /scale\(1\)/.test(style("badge").transform),
        "identity in the CSS: " + style("pct").transform + " / " + style("badge").transform);
      nn.check(style("badge").transformOrigin === "25% 50%", "originX 0.25: " + style("badge").transformOrigin);
    },
  },
  {
    name: "a scroll: JS hears it (useMotionValueEvent), native's elements are not rendered again, the function transform is",
    run: function () {
      __test.setPage(JSON.stringify({ y: 500 }));
      __webTest.emit("scroll", "{}");
      __test.setPage(JSON.stringify({ y: 900 }));
      __webTest.emit("scroll", "{}");
    },
  },
  {
    name: "after two scrolls",
    run: function () {
      nn.check(+nn.text(byTestId("heard")) >= 2, "useMotionValueEvent heard the scrolls: " + nn.text(byTestId("heard")));
      nn.check(/rotate\(90deg\)/.test(style("spin").transform || ""), "the function transform re-rendered in JS: " + style("spin").transform);
      nn.check(/translateY\(0px\)/.test(style("hero").transform) && /scaleX\(1\)/.test(style("bar").transform),
        "native's elements still at identity: " + style("hero").transform + " " + style("bar").transform);
      nn.check(mv("card").y && mv("card").y[0] === 0, "the card still shows identity for native");
      nn.check(/translateY\(0px\)/.test(style("pct").transform) && /rotate\(0deg\)/.test(style("badge").transform) && /rotate\(0deg\)/.test(style("turn").transform),
        "native's unit / rotate elements still at identity: " + style("pct").transform + " / " + style("badge").transform);
      nn.check(nn.text(byTestId("pct-value")) === "-45%", "JS's value of a % map at 900 px: mixed, not stepped (Motion's -45%): " + nn.text(byTestId("pct-value")));
      nn.check(/translateX\(18px\)/.test(style("mixed").transform || ""), "JS's mixed-unit map at 900 px (50% → 10px, 0.8 in: Motion's 18px): " + style("mixed").transform);
    },
  },
];
