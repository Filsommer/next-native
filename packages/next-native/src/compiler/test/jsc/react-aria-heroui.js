var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function box(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function all(root, pred) { var out = []; (function walk(n) { if (n.tag && n.tag !== "#text" && pred(n)) out.push(n); (n.children || []).forEach(walk); })(nn.tree(root.id)); return out; }
function roles(root, r) { return all(root, function (n) { return n.props.role === r; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(box("log")); }
function ov(text) { return nn.find(-1, function (n) { return n.tag === "nn-overlay" && nn.text(n).indexOf(text) >= 0; }); }
function step(name, fn) { return { name: name, run: function () { try { fn(); } catch (e) { nn.check(false, name + " THREW " + e); } } }; }
function nocrash(id) { var b = box(id); var t = b ? nn.text(b) : "(no box)"; nn.check(b && t.indexOf("CRASH:") < 0, id + " renders: " + t.slice(0, 140)); return b && t.indexOf("CRASH:") < 0; }
var TIP = "[project]/components/tip.tsx [app-client] (ecmascript)";
globalThis.__scenario = [
  step("HeroUI Tooltip: the bundle evaluates and its island mounts (its Trigger's useFocusable: the shim's)", function () {
    nn.check(typeof __nnMountIsland === "function", "islands bundle evaluated: " + typeof __nnMountIsland);
    __nnMountIsland(-2, TIP, "default", "{}");
    nn.check(nn.text(-2).indexOf("Hover me") >= 0, "Tip renders: " + nn.text(-2).slice(0, 80));
    var tips = all({ id: -2 }, function (n) { return n.tag === "nn-overlay"; });
    nn.check(tips.length === 2 && tips.every(function (o) { return o.props.kind === "tooltip"; }), "two tooltip overlays: " + tips.length);
    var b = all({ id: -2 }, function (n) { return n.tag === "button"; })[0];
    var t = all({ id: -2 }, function (n) { return n.props["data-slot"] === "tooltip-trigger"; })[0];
    nn.check(b && tips[0] && b.props.$nnTrigger === tips[0].props.for, "a Button trigger carries its tooltip's id: " + JSON.stringify(b && b.props.$nnTrigger));
    nn.check(t && tips[1] && t.props.$nnTrigger === tips[1].props.for && t.props.role === "button", "Tooltip.Trigger (useFocusable) carries its tooltip's id: " + JSON.stringify(t && t.props.$nnTrigger) + " / " + JSON.stringify(tips[1] && tips[1].props.for));
  }),
  step("mount", function () { __nnMountIsland(-1, LAB, "default", "{}"); nn.check(!!box("log"), "mounted: " + nn.text(-1).slice(0, 200)); }),
  step("renders", function () { ["modal", "select", "tabs", "accordion", "switch", "checkbox", "dropdown", "slider", "radio", "popover", "textfield"].forEach(nocrash); }),
  step("modal", function () {
    nn.tap(nn.byText(box("modal").id, "Open modal"));
    var o = ov("Modal title"); nn.check(o && o.props.open === true, "modal opens");
    if (o) { nn.tap(nn.byText(o.id, "Close modal")); o = ov("Modal title"); nn.check(!o || o.props.open === false, "slot=close closes"); if (o) dispatch(o, "onClosed"); }
    nocrash("modal");
  }),
  step("select", function () {
    var b = box("select"); nn.check(nn.text(b).indexOf("Select one") >= 0, "placeholder: " + nn.text(b));
    var t = roles(b, "option").filter(function (o) { return nn.text(o).indexOf("Texas") >= 0; })[0];
    nn.check(!!t, "options: " + roles(b, "option").length);
    if (t) { nn.tap(t); nn.check(log() === "log:state texas", "onChange: " + log()); nn.check(nn.text(box("select")).indexOf("Texas") >= 0, "value shown: " + nn.text(box("select"))); }
  }),
  step("tabs", function () {
    var t = nn.text(box("tabs")); nn.check(t.indexOf("Overview panel") >= 0 && t.indexOf("Analytics panel") < 0, "first panel: " + t);
    nn.tap(roles(box("tabs"), "tab")[1]); t = nn.text(box("tabs")); nn.check(t.indexOf("Analytics panel") >= 0, "switch: " + t);
  }),
  step("accordion", function () {
    nn.tap(nn.byText(box("accordion").id, "Question one"));
    var p = all(box("accordion"), function (n) { return n.props.role === "group" && nn.text(n).indexOf("Answer one") >= 0; })[0];
    nn.check(p && !p.props.hidden, "panel shown: " + JSON.stringify(p && { hidden: p.props.hidden, aria: p.props["aria-hidden"] }));
  }),
  step("switch / checkbox / radio", function () {
    nn.tap(roles(box("switch"), "switch")[0]); nn.check(log() === "log:switch true", "switch: " + log());
    nn.tap(roles(box("checkbox"), "checkbox")[0]); nn.check(log() === "log:check true", "checkbox: " + log());
    nn.check(roles(box("radio"), "radio").length === 2, "one control per Radio (RadioField + RadioButton): " + roles(box("radio"), "radio").length);
    nn.check(roles(box("switch"), "switch").length === 1 && roles(box("checkbox"), "checkbox").length === 1, "one switch, one checkbox: " + roles(box("switch"), "switch").length + "/" + roles(box("checkbox"), "checkbox").length);
    nn.tap(roles(box("radio"), "radio")[1]); nn.check(log() === "log:radio b", "radio: one onChange(b): " + log());
  }),
  step("dropdown", function () {
    nn.tap(nn.byText(box("dropdown").id, "Actions"));
    var items = roles(box("dropdown"), "menuitem"); nn.check(items.length === 2, "items: " + items.length);
    if (items[1]) { nn.tap(items[1]); nn.check(log() === "log:action delete", "onAction: " + log()); }
  }),
  step("slider", function () {
    var s = nn.find(box("slider").id, function (n) { return n.props.$nnSlider; });
    nn.check(s && s.props.$nnSlider.values[0] === 30, "native slider: " + JSON.stringify(s && s.props.$nnSlider));
    nn.check(nn.text(box("slider")).indexOf("30") >= 0, "output: " + nn.text(box("slider")));
  }),
  step("popover", function () {
    nn.tap(nn.byText(box("popover").id, "Open popover"));
    var o = ov("Pop title"); nn.check(o && o.props.open === true, "popover opens");
  }),
];
