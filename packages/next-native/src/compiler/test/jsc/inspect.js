// The dev inspector's client side (inspect.test.ts): __nnInspectNode for the elements of a mounted island.
function inspect(node) { return JSON.parse(__nnInspectNode(node.id)); }
function at(loc, line, column, what) {
  nn.check(loc && loc.file === "app/card.tsx" && loc.line === line && loc.column === column, what + ": " + JSON.stringify(loc));
}

globalThis.__scenario = [
  {
    name: "mount",
    run: function () {
      __nnMountIsland(-1, "[project]/app/card.tsx", "default", "{}", 1);
      nn.check(nn.text(-1) === "Count: 0", "rendered: " + nn.text(-1));
    },
  },
  {
    name: "host element of the island's component",
    run: function () {
      var button = nn.find(-1, function (n) { return n.tag === "button"; });
      var r = inspect(button);
      at(r.source, 12, 7, "the <button> JSX");
      nn.check(r.owners.length === 1 && r.owners[0].name === "Card" && r.owners[0].file === "app/card.tsx" && r.owners[0].rendered === null,
        "owner Card, the island's root (rendered by the server): " + JSON.stringify(r.owners));
    },
  },
  {
    name: "host element of a nested component",
    run: function () {
      var span = nn.find(-1, function (n) { return n.tag === "span"; });
      var r = inspect(span);
      at(r.source, 5, 10, "the <span> JSX in Label");
      nn.check(r.owners.map(function (o) { return o.name; }).join() === "Label,Card", "owners Label, Card: " + JSON.stringify(r.owners));
      at(r.owners[0].rendered, 13, 9, "Label rendered at <Label n={n} />");
      nn.check(r.owners[1].file === "app/card.tsx", "Card's file");
    },
  },
  {
    name: "unknown ids",
    run: function () {
      nn.check(__nnInspectNode(987654) === null, "no record for an unknown view");
    },
  },
];
