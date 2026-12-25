// The motion shim's layout props (src/runtime/shims/motion.js → native's DOM/NNLayoutProjection) in JavaScriptCore:
// the `$layout` prop each layout component gives native, its tick (Motion's willUpdate: each re-render unless a
// layoutDependency stays, a presence change), the layout transition, LayoutGroup's group and id namespace, and a
// leaving shared element held until native's `layoutExitComplete`.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function layout(id) { var n = byTestId(id); return n && n.props.$layout; }
function events(id) { var n = byTestId(id); return (n && n.props.$events) || []; }

globalThis.__scenario = [
  {
    name: "mount: layout components carry $layout (mode, transition, tick 0); none for SVG, none for a plain element",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var h = layout("handle");
      nn.check(h && h.m === "both" && h.k === 0 && h.t.k === "s" && Math.abs(h.t.st - 685.4) < 0.5 && Math.abs(h.t.da - 41.89) < 0.05,
        "the handle: a visualDuration spring: " + JSON.stringify(h));
      nn.check(!layout("svg") && !layout("toggle"), "no $layout on an svg or a plain button");
      var d = layout("dep");
      nn.check(d.m === "position" && d.t.k === "e" && d.t.du === 0.6 && d.t.e.join() === "0,0,0.58,1", "transition.layout: " + JSON.stringify(d));
    },
  },
  {
    name: "a re-render ticks (Motion measures it); a layoutDependency that stays does not",
    run: function () {
      dispatch(byTestId("toggle"), "onClick", {});
      nn.check(layout("handle").k === 1, "toggled: tick " + layout("handle").k);
      var k = layout("dep").k;
      dispatch(byTestId("dep-render"), "onClick", {});
      nn.check(layout("dep").k === k, "same dependency: no tick " + layout("dep").k);
      dispatch(byTestId("dep-change"), "onClick", {});
      nn.check(layout("dep").k === k + 1 && layout("dep").d === "1", "dependency changed: tick " + JSON.stringify(layout("dep")));
    },
  },
  {
    name: "LayoutGroup: members share a group; its id namespaces layoutIds; a borderRadius in style is passed for correction",
    run: function () {
      var a = layout("acc-1"), b = layout("acc-2");
      nn.check(a.g && a.g === b.g, "one group: " + a.g + " " + b.g);
      nn.check(layout("nsid").id === "g-x", "namespaced: " + layout("nsid").id);
      nn.check(a.r === 10, "radius: " + a.r);
      nn.check(!layout("handle").g, "outside a group: none");
    },
  },
  {
    name: "shared: a modal takes the button's layoutId; closing keeps it (present 0) until native's layoutExitComplete",
    run: function () {
      nn.check(layout("trigger").id === "modal" && events("trigger").indexOf("onLayoutAnimationStart") >= 0, "the trigger: " + JSON.stringify(layout("trigger")));
      dispatch(byTestId("trigger"), "onClick", {});
      var m = layout("modal");
      nn.check(m && m.id === "modal" && m.t.k === "s" && m.t.st === 300, "the modal: " + JSON.stringify(m));
      var k = m.k;
      dispatch(byTestId("close"), "onClick", {});
      m = layout("modal");
      nn.check(m && m.p === 0 && m.k === k + 1 && events("modal").indexOf("onLayoutExitComplete") >= 0, "leaving: held, present 0: " + JSON.stringify(m) + " " + events("modal"));
      dispatch(byTestId("modal"), "onLayoutExitComplete", {});
      nn.check(!byTestId("modal"), "removed once native reports its layout exit");
    },
  },
  {
    name: "arc() on transition.layout.path (a path alone is a defined transition: Motion's 0.3 s easeInOut); Reorder.Item is a layout li in its Group's ul",
    run: function () {
      var t = layout("arc").t;
      nn.check(t.k === "e" && t.du === 0.3 && t.e.join() === "0.42,0,0.58,1" && t.arc && t.arc.s === 0.3 && t.arc.pk === 0.5, "arc: " + JSON.stringify(t));
      var ri = byTestId("ri"), rg = byTestId("rg");
      nn.check(ri && ri.tag === "li" && ri.props.$layout && ri.props.$layout.m === "both" && rg.tag === "ul" && !rg.props.$layout, "reorder: " + (ri && ri.tag) + " " + (rg && rg.tag));
    },
  },
];
