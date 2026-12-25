var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function box(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function opts() { var out = []; (function walk(n) { if (n.tag && n.props && n.props.role === "option") out.push(nn.text(n)); (n.children || []).forEach(walk); })(nn.tree(box("box").id)); return out.join("|"); }
globalThis.__scenario = [{ name: "ComboBox controlled items: the app filters (fuzzy), React Aria does not filter again", run: function () {
  __nnMountIsland(-1, LAB, "default", "{}");
  nn.check(opts() === "Next.js|Nuxt.js|Remix", "all items first: " + opts());
  var input = nn.find(-1, function (n) { return n.tag === "input"; });
  __test.setValue(input.id, "nxt"); __nnDispatch(input.id, "onChange", "{}");
  nn.check(nn.text(box("count")) === "app items:2", "the app's filter leaves 2: " + nn.text(box("count")));
  nn.check(opts() === "Next.js|Nuxt.js", "options shown after typing 'nxt': [" + opts() + "]");
} }];
