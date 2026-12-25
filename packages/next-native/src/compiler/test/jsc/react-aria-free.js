// react-aria-free*.tsx.fixture: React Aria's DOM-free hooks render natively (de-DE), VisuallyHidden's element keeps its
// styles and a focus of a focusable one does not throw. Values are Chrome's (Intl's de-DE).
function part(name) {
  var LAB = "[project]/app/" + name + ".tsx [app-client] (ecmascript)", root = name === "lab" ? -1 : -2;
  function box(id) { return nn.find(root, function (n) { return n.props["data-testid"] === id; }); }
  function is(id, want) { var b = box(id); var t = b ? nn.text(b) : "(none)"; nn.check(t.replace(/ /g, " ") === want, name + " " + id + ": " + t); }
  return { name: name, run: function () {
    nn.check(typeof __nnMountIsland === "function", "bundle evaluated");
    __nnMountIsland(root, LAB, "default", "{}");
    is("filter", "true"); is("locale", "de-DE ltr true"); is("date", "1. Januar 1970"); is("number", "1.234,50 €"); is("collator", "a2,a10");
    is("list", "a, b und c"); is("message", "Hallo {name}"); is("ssr", "false"); is("id", "id"); is("dom", "id");
    nn.tap(box("press")); is("pressed", "ab");
    var s = box("vh") && box("vh").props.style || {};
    nn.check(box("vh").tag === "span" && s.position === "absolute" && s.width === "1px" && s.overflow === "hidden", name + " VisuallyHidden style: " + JSON.stringify(s));
    nn.check(!!box("vh2"), name + " useVisuallyHidden");
    var skip = box("skip");
    nn.check(skip.props.style && skip.props.style.position === "absolute", name + " skip link hidden: " + JSON.stringify(skip.props.style));
    __nnDispatch(skip.id, "onFocus", "{}"); __nnDispatch(skip.id, "onBlur", "{}");
    nn.check(!!box("skip"), name + " still mounted after focus / blur");
    nn.check(nn.text(box("skip")) === "Skip", name + " skip after focus: " + JSON.stringify(box("skip").props.style));
  } };
}
// imports the dev engine keeps whole: the island mounts
function mounts(name, i) {
  return { name: name, run: function () {
    __nnMountIsland(-3 - i, "[project]/app/" + name + ".tsx [app-client] (ecmascript)", "default", "{}");
    nn.check(nn.text(nn.tree(-3 - i)) === "true", name + ": " + nn.text(nn.tree(-3 - i)));
  } };
}
globalThis.__scenario = [part("lab"), part("barrel")].concat(["dev-untyped", "dev-namespace", "dev-side", "dev-reexport", "dev-norac"].map(mounts));
