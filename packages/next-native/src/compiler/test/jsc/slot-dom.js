// A client list whose items a Server Component passed as children (a slot whose client islands are portalled,
// runtime/islands.js): the DOM has the items inside the list, so the list finds them with querySelectorAll and an item
// finds the list with closest() (cmdk selects its first item so: shadcn-v4's docs, corpus-gaps-8). The slot's element
// is the list's child (the DOM's: the server children's elements; here the islands' are inside it); a slot's text is
// its server children's (an item named by its textContent, as cmdk's).
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var item = function (at, n) { return { at: at, module: K("item"), export: "default", props: { n: n } }; };

globalThis.__scenario = [
  {
    name: "mount a list whose items are a server slot's islands",
    run: function () {
      __nnMountIsland(-10, K("list"), "default", JSON.stringify({ children: { $nnSlot: -11, islands: [item(-12, 1), item(-13, 2)] } }));
    },
  },
  {
    name: "the list finds its items, an item finds its list",
    run: function () {
      nn.check(nn.text(-10).indexOf("found 2 first 1 children 2") >= 0, "the list's querySelectorAll: " + nn.text(-10));
      nn.check(nn.text(-12) === "item 1 in list", "item 1's closest(): " + nn.text(-12));
      nn.check(nn.text(-13) === "item 2 in list", "item 2's closest(): " + nn.text(-13));
      // an item whose label is server children (native renders them): its textContent is that text, as in the DOM
      var formOp = __nn.formOp;
      __nn.formOp = function (op, id, arg) {
        if (op !== "slot") return formOp(op, id, arg);
        return id === -21 ? JSON.stringify([{ $nnEl: { tag: "svg", props: {} } }, " ", { $nnEl: { tag: "span", props: { children: ["Calendar"] } } },
          { $nnEl: { module: K("item"), export: "default", props: { children: ["not mine"] } } }]) : "[]";
      };
      __nnMountIsland(-20, K("label"), "default", JSON.stringify({ children: { $nnSlot: -21, islands: [] } }));
      __nn.formOp = formOp;
    },
  },
  {
    name: "the label's textContent is its server children's text",
    run: function () {
      nn.check(nn.text(-20).indexOf('value " Calendar"') >= 0, "textContent: " + nn.text(-20));
    },
  },
];
