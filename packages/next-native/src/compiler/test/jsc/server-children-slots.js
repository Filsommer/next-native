// server-children-slots (server-children-slots.test.ts): server children as a slot per React child reach a wrapper's
// Children.toArray one by one, keyed; one slot stays one child. A child keyed by its place keeps its fiber (and the
// islands nested in it) when a second child starts to render (reorder-followups-skeptic: a late <Suspense> sibling; native
// keyed the lone slot only from two children on, so React swapped an unkeyed slot for a keyed one and mounted it again).
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
function all(root, tag) { var out = []; (function walk(n) { if (!n) return; if (n.tag === tag) out.push(n); (n.children || []).forEach(walk); })(nn.tree(root)); return out; }
globalThis.__scenario = [
  {
    name: "mount: three slots keyed a, b, c; and one slot",
    run: function () {
      __nnMountIsland(-10, K("order"), "default", JSON.stringify({ children: [
        { $nnSlot: -101, islands: [], key: "a" }, { $nnSlot: -102, islands: [], key: "b" }, { $nnSlot: -103, islands: [], key: "c" }] }));
      __nnMountIsland(-20, K("order"), "default", JSON.stringify({ children: { $nnSlot: -201, islands: [] } }));
    },
  },
  {
    name: "each slot is a child, reversed by the wrapper, with the server's key",
    run: function () {
      var ul = all(-10, "ul")[0], lis = all(-10, "li"), slots = all(-10, "nn-slot");
      nn.check(ul && ul.props["data-count"] === 3 && lis.length === 3 && slots.map(function (s) { return s.props.slot; }).join() === "-103,-102,-101"
        && lis.map(function (l) { return l.props["data-key"]; }).join() === ".$c,.$b,.$a",
        "3 children, reversed, keyed (MAIN: 1): " + JSON.stringify(nn.tree(-10)));
      var one = all(-20, "li");
      nn.check(all(-20, "ul")[0].props["data-count"] === 1 && one.length === 1 && all(-20, "nn-slot")[0].props.slot === -201, "one slot is one child: " + JSON.stringify(nn.tree(-20)));
    },
  },
  {
    name: "a lone slot keyed by its place, then a second child: the first slot's nested island stays mounted",
    run: function () {
      function slot(id, key) { return { $nnSlot: id, islands: id === -301 ? [{ at: -311, module: K("probe"), export: "default", props: {} }] : [], key: key }; }
      globalThis.__shell = __nnMountIsland(-30, K("shell"), "default", JSON.stringify({ children: slot(-301, "0") }));
    },
  },
  {
    name: "late child arrives",
    run: function () {
      nn.check(globalThis.__probeMounts === 1, "the nested island mounted once: " + globalThis.__probeMounts);
      __nnUpdateIsland(globalThis.__shell, JSON.stringify({ children: [{ $nnSlot: -301, islands: [{ at: -311, module: K("probe"), export: "default", props: {} }], key: "0" }, { $nnSlot: -302, islands: [], key: "1" }] }));
    },
  },
  {
    name: "the first slot kept its fiber",
    run: function () {
      nn.check(globalThis.__probeMounts === 1 && all(-30, "nn-slot").map(function (s) { return s.props.slot; }).join() === "-301,-302",
        "keyed \"0\" -> [\"0\", \"1\"]: the nested island kept its state (MAIN sent the lone slot unkeyed: mounted again): mounts " + globalThis.__probeMounts + " " + JSON.stringify(nn.tree(-30)));
    },
  },
];
