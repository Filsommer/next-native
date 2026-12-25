// cmdk's scroll-on-mount (shadcn-v4's command docs, islands-leftovers): a store read through useSyncExternalStore by
// items a server slot passes in, and a layout effect that re-renders (setState) and then queries the items' committed
// attributes. In the DOM the store's subscribers re-render in that same synchronous render, so the query sees them.
// The slot's elements did not re-render themselves (their fibers' alternates are stale) while their first island went
// away (cmdk's Empty): the query walked the stale tree and found no item.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var item = function (at, label) { return { at: at, module: K("cmdk"), export: "Item", props: { label: label } }; };
function mount(root, slot, a, b, screen) {
  __nnMountIsland(root, K("cmdk"), "Command", JSON.stringify({ children: { $nnSlot: slot, islands: [{ at: a - 100, module: K("cmdk"), export: "Empty", props: {} }, item(a, "Calendar"), item(b, "Emoji")] } }), screen);
}

globalThis.__scenario = [
  { name: "mount a command whose items are a server slot's islands (one root per island)", run: function () { mount(-10, -11, -12, -13); } },
  {
    name: "its scroll step found the selected item",
    run: function () {
      nn.check(nn.text(-12) === "Calendar selected", "item 1: " + nn.text(-12));
      nn.check(nn.text(-10).indexOf("scrolled to Calendar (1 not selected)") >= 0, "the command's log: " + nn.text(-10));
    },
  },
  { name: "mount the same on a screen (islands share the screen's root)", run: function () { mount(-20, -21, -22, -23, 7); } },
  {
    name: "its scroll step found the selected item too",
    run: function () {
      nn.check(nn.text(-22) === "Calendar selected", "item 1: " + nn.text(-22));
      nn.check(nn.text(-20).indexOf("scrolled to Calendar (1 not selected)") >= 0, "the command's log: " + nn.text(-20));
    },
  },
];
