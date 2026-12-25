// prop-host-element: a host element in a client component's prop (prop-host-element.test.ts): Base UI's Button clones
// render={<a href="/" />} with its className and children; text and a nested element in a prop element render.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
function find(root, tag) { return nn.find(root, function (n) { return n.tag === tag; }); }
globalThis.__scenario = [
  {
    name: "mount: Base UI's render={<a />} and an element with text and a nested element",
    run: function () {
      __nnMountIsland(-10, K("part"), "default", JSON.stringify({ label: "New Chat", render: { $nnEl: { tag: "a", props: { href: "/" } } } }));
      __nnMountIsland(-20, K("show"), "default", JSON.stringify({ el: { $nnEl: { tag: "a", key: "k", props: { href: "/x", className: "px-3",
        children: ["Go ", { $nnEl: { tag: "b", props: { children: "home" } } }] } } } }));
    },
  },
  {
    name: "the part's className and children are in the <a>",
    run: function () {
      var a = find(-10, "a");
      nn.check(a && a.props.href === "/" && a.props.className === "pill" && nn.text(a) === "New Chat",
        "one <a href=/ class=pill>New Chat</a>: " + JSON.stringify(nn.tree(-10)));
      var b = find(-20, "a");
      nn.check(b && b.props.href === "/x" && b.props.className === "px-3" && nn.text(b) === "Go home" && find(b.id, "b"),
        "<a href=/x class=px-3>Go <b>home</b></a>: " + JSON.stringify(nn.tree(-20)));
    },
  },
];
