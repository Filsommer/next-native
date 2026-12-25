// Scenario helpers over the harness's __test API (the fake native view tree).
var nn = {
  tree: function (rootId) { return JSON.parse(__test.tree(rootId)); },
  text: function (node) {
    if (typeof node === "number") node = nn.tree(node);
    return node.tag === "#text" ? node.text : (node.children || []).map(nn.text).join("");
  },
  /** first node under rootId matching pred(node) (depth-first) */
  find: function (rootId, pred) {
    var stack = [nn.tree(rootId)];
    while (stack.length) {
      var n = stack.shift();
      if (n.tag && pred(n)) return n;
      stack = (n.children || []).concat(stack);
    }
    return null;
  },
  /** the element listening to `event` whose text contains `label` */
  byText: function (rootId, label, event) {
    event = event || "onClick";
    return nn.find(rootId, function (n) { return (n.props.$events || []).indexOf(event) >= 0 && nn.text(n).indexOf(label) >= 0; });
  },
  tap: function (node) { return __nnDispatch(node.id, "onClick", "{}"); },
  check: function (ok, what) { __test.check(!!ok, what); },
  /** a full synchronous collection of the JS heap (JavaScriptCore's debugging SPI: harness.swift JSCDebug) */
  gc: function () { __test.gc(); },
  /** the heap after the last collection: {heapSize, objectCount, extraMemorySize, types} (bytes, live cells, cells by type) */
  heap: function () { return JSON.parse(__test.heap()); },
  /** Flight id of a registry key, as native gets it from module-map.json (release bundles only) */
  flightId: function (key) {
    var idMap = JSON.parse(__nnRuntimeInfo()).idMap;
    for (var id in idMap) if (idMap[id] === key) return Number(id);
    return null;
  },
};
