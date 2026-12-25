// router-details: `element.id` in client code is the id attribute, as Chrome's (MAIN gave the runtime's instance
// number: next-conformance's client-params-shallow-routing read `document.activeElement.id` → 5).
var K = "[project]/app/ids.tsx";
var root = -30;
function input() { return nn.find(root, function (n) { return n.tag === "input"; }); }
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(root, K, "default", "{}"); } },
  { name: "e.target.id / e.currentTarget.id in a handler are the attribute", run: function () {
    nn.tap(input());
    nn.check(nn.text(root).indexOf("clicked name/name") >= 0, "handler saw: " + JSON.stringify(nn.text(root)));
  } },
  { name: "a ref's id, and an element without one", run: function () {
    nn.check(globalThis.__ids.input.id === "name", "ref.id: " + JSON.stringify(globalThis.__ids.input.id));
    nn.check(globalThis.__ids.plain.id === "", "no id attribute: " + JSON.stringify(globalThis.__ids.plain.id));
    nn.check(globalThis.__ids.byId("name") === globalThis.__ids.input, "document.getElementById finds it");
  } },
  { name: "setting el.id sets the attribute (native sees it)", run: function () {
    globalThis.__ids.input.id = "renamed";
    nn.check(globalThis.__ids.input.id === "renamed" && globalThis.__ids.input.getAttribute("id") === "renamed", "id after set: " + globalThis.__ids.input.id);
  } },
  { name: "getElementById / querySelector find it by its new id (the attribute), not the old one", run: function () {
    var el = globalThis.__ids.input;
    nn.check(globalThis.__ids.byId("renamed") === el, "getElementById('renamed'): " + globalThis.__ids.byId("renamed"));
    nn.check(globalThis.__ids.qRenamed() === el, "querySelector('#renamed'): " + globalThis.__ids.qRenamed());
    nn.check(globalThis.__ids.byId("name") === null, "getElementById('name') after the rename: " + globalThis.__ids.byId("name"));
    nn.check(el.matches("#renamed"), "matches('#renamed')");
  } },
  { name: "native's props carry it", run: function () {
    nn.check(input().props.id === "renamed", "native props.id: " + JSON.stringify(input().props.id));
  } },
];
