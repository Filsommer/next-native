// slot-child-refs: a ref a component clones onto its only child (Radix's Slot, Ark's asChild, Base UI's render) when
// that child is server children: React hands out the JS `nn-slot`'s instance, which stands for the one server element
// it shows (native answers its ops for that element: NNFormsBridge lentChild); its tag name is that element's, as in a
// DOM (MAIN: "NN-SLOT"). Over several elements the slot is a plain wrapper and keeps its own name.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };

globalThis.__scenario = [
  {
    name: "mount triggers over one server <a>, and over two server elements",
    run: function () {
      var formOp = __nn.formOp;
      __nn.formOp = function (op, id, arg) {
        if (op !== "slot") return formOp(op, id, arg);
        return id === -31 ? JSON.stringify([{ $nnEl: { tag: "a", props: { href: "/x", children: ["Docs"] } } }])
          : id === -41 ? JSON.stringify([{ $nnEl: { tag: "p", props: {} } }, " ", { $nnEl: { tag: "p", props: {} } }]) : "[]";
      };
      __nnMountIsland(-30, K("trigger"), "default", JSON.stringify({ children: { $nnSlot: -31, islands: [] } }));
      __nnMountIsland(-40, K("trigger"), "default", JSON.stringify({ children: { $nnSlot: -41, islands: [] } }));
      globalThis.__restoreFormOp = formOp;
    },
  },
  {
    name: "the ref's tag name is the server element's",
    run: function () {
      __nn.formOp = globalThis.__restoreFormOp;
      nn.check(nn.text(-30).indexOf("tag A/A text Docs") >= 0, "one server <a>: " + nn.text(-30));
      nn.check(nn.text(-40).indexOf("tag NN-SLOT/NN-SLOT") >= 0, "two server elements: " + nn.text(-40));
    },
  },
];
