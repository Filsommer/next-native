// web-island-host-props.test.ts: a native element in a web island's props, a cycle, React's ref.
var DIALOG = "[project]/app/dialog.tsx";
var web = function (rootId) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === DIALOG; }); };
var replies = [];
__nn.webReply = function (viewId, callId, ok, json) { replies.push([callId, ok, json]); };
var ops = [];
var formOp = __nn.formOp;
__nn.formOp = function (name, id) { ops.push([name, id]); return formOp ? formOp.apply(this, arguments) : ""; };

globalThis.__scenario = [
  {
    name: "a ref holding a native <button>, given to a web island, crosses as {$nnHost: path}",
    run: function () {
      __nnMountIsland(-1, "[project]/app/picker.tsx", "default", "{}");
      var button = nn.byText(-1, "globe", "onClick");
      nn.check(button !== null, "the trigger: " + nn.text(-1));
      nn.tap(button);
      var w = web(-1);
      nn.check(w !== null, "the dialog is an nn-web element: " + nn.text(-1));
      var p = JSON.parse(w.props.props);
      nn.check(JSON.stringify(p.trigger) === JSON.stringify({ current: { $nnHost: "trigger.current" } }), "trigger: " + JSON.stringify(p.trigger));
      nn.check(JSON.stringify(p.nested) === JSON.stringify({ list: [{ current: { $nnHost: "nested.list.0.current" } }] }), "nested: " + JSON.stringify(p.nested));
      nn.check(JSON.stringify(p.twice) === JSON.stringify([{ n: 1 }, { n: 1 }]), "a shared object is no cycle: " + JSON.stringify(p.twice));
      nn.check(!("ref" in p), "React's ref of the island is left out");
      nn.check(JSON.stringify(p.data) === JSON.stringify({ ref: { current: 2 } }), "a key named ref in data stays: " + JSON.stringify(p.data));
      // the page's stand-in: base-ui's finalFocus focus({preventScroll}) when the dialog closes
      ops.length = 0;
      __nnDispatch(w.id, "onWebCall", JSON.stringify({ fn: "$nnHost", args: ["trigger.current", "focus", { preventScroll: true }], callId: 1 }));
      nn.check(ops.some(function (o) { return o[0] === "focus" && o[1] === button.id; }), "focus ran on the native button: " + JSON.stringify(ops));
      nn.check(JSON.stringify(replies[0]) === JSON.stringify([1, true, "null"]), "reply: " + JSON.stringify(replies[0]));
      __nnDispatch(w.id, "onWebCall", JSON.stringify({ fn: "$nnHost", args: ["trigger.current", "remove"], callId: 2 }));
      __nnDispatch(w.id, "onWebCall", JSON.stringify({ fn: "$nnHost", args: ["twice.0", "focus"], callId: 3 }));
      nn.check(replies[1][1] === false && replies[2][1] === false, "only those methods, only on native elements: " + JSON.stringify(replies));
    },
  },
  {
    name: "a cyclic prop fails with the island and the prop's path, not JSON.stringify's error",
    run: function () {
      __nnMountIsland(-2, "[project]/app/loop.tsx", "default", "{}");
      nn.check(web(-2) === null, "the island did not render: " + nn.text(-2));
    },
  },
];
