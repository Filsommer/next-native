// The motion-scroll lab against a binary built before motion-scroll-units-rotate (NN_MOTION_DRAWS="": its formOp
// answers "" to "motionDraws"): such a binary draws no rotate and takes a unit step's numbers as px, so the shim keeps
// rotate and unit steps on the JS path (CSS from each render, a re-render per scroll) and hands native only number
// maps of x / y / scale / opacity, as before (skeptic §3.2: MAIN froze a scroll rotate at 0 deg, drew 40vw as 40 px).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function mv(id) { return byTestId(id).props.$mv || {}; }
function style(id) { return byTestId(id).props.style || {}; }
function J(v) { return JSON.stringify(v); }

globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, LAB, "default", "{}"); } },
  {
    name: "after the effects: no rotate and no unit step in $mv; number maps still native's",
    run: function () {
      var badge = mv("badge");
      nn.check(!badge.rotate && badge.scale, "the badge's rotate JS's, its scale native's: " + J(badge));
      nn.check(!mv("pct").y && !mv("vh").y && !mv("into").x && !mv("turn").rotate, "unit steps JS's: " + J([mv("pct"), mv("vh"), mv("into"), mv("turn")]));
      var tilt = mv("tilt");
      nn.check(tilt.x && !tilt.rotate, "a drag's rotate JS's, its x native's: " + J(tilt));
      nn.check(mv("hero").y && mv("header").opacity, "number maps native's: " + J([mv("hero"), mv("header")]));
      nn.check(/rotate\(0\.05\d*turn\)/.test(style("turn-tilt").transform || ""), "the turn card at rest in its CSS: " + style("turn-tilt").transform);
    },
  },
  { name: "scroll", run: function () { __test.setPage(JSON.stringify({ y: 900 })); __webTest.emit("scroll", "{}"); } },
  {
    name: "after the scroll: JS re-rendered the rotate and unit values",
    run: function () {
      nn.check(/rotate\((?!0deg)[\d.]+deg\)/.test(style("badge").transform || ""), "the badge rotates in its CSS: " + style("badge").transform);
      nn.check(/translateY\(-45%\)/.test(style("pct").transform || ""), "a % y in its CSS (Motion's -45%): " + style("pct").transform);
      nn.check(/translateY\(18vh\)/.test(style("vh").transform || ""), "a vh y in its CSS: " + style("vh").transform);
      nn.check(/rotate\(0\.45\d*turn\)/.test(style("turn").transform || ""), "turn in its CSS: " + style("turn").transform);
      nn.check(/translateY\(0px\)/.test(style("hero").transform), "the hero (a number map) still native's: " + style("hero").transform);
    },
  },
];
