// next-conformance-10 / app-router-conformance-21: a client prop holding itself reaches islands as {"$nnId": key, …} around {"$nnCycle": key}
// (native FlightTreeBuilder `Cycle`): one object, whose member is that object (next-conformance-10.test.ts).
var root = -98;
globalThis.__scenario = [
  { name: "mount with a self-referencing prop", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 4 }), 4);
    __nnMountIsland(root, "[project]/app/page.tsx", "default",
      JSON.stringify({ testProp: { $nnId: "9:props:testProp", self: { $nnCycle: "9:props:testProp" }, n: 1 },
        // (FlightTreeBuilder's output for `arr.push(arr)` and `{a, b}` with `a.b = b`, `b.a = a`: Flight main.swift / FlightTests.kt)
        arr: { $nnArr: [1, { $nnCycle: "9:props:arr" }], $nnId: "9:props:arr" },
        a: { $nnId: "9:props:a", b: { a: { $nnCycle: "9:props:a" }, name: "b" }, name: "a" },
        b: { $nnId: "9:props:a:b", a: { b: { $nnCycle: "9:props:a:b" }, name: "a" }, name: "b" } }), 4);
  } },
  { name: "the object is its own member", run: function () {
    nn.check(nn.text(root).indexOf("cycle 1") >= 0, "rendered: " + nn.text(root));
    var p = globalThis.__cycleProp;
    nn.check(p && p.self === p && !("$nnId" in p), "one object, no marker left: " + (p && Object.keys(p)));
    var r = globalThis.__cycleRest;
    nn.check(Array.isArray(r.arr) && r.arr.length === 2 && r.arr[0] === 1 && r.arr[1] === r.arr, "an array holding itself: " + JSON.stringify(Object.keys(r.arr)));
    nn.check(r.a.b.a === r.a && r.b.a.b === r.b && !("$nnId" in r.b), "a mutual cycle per prop");
  } },
];
