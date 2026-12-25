var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function box(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function all(root, pred) { var out = []; (function walk(n) { if (n.tag && n.tag !== "#text" && pred(n)) out.push(n); (n.children || []).forEach(walk); })(nn.tree(root.id)); return out; }
function roles(root, r) { return all(root, function (n) { return n.props.role === r; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(box("log")); }
function type(input, text) { __test.setValue(input.id, text); dispatch(input, "onChange", {}); }
function names(list) { return list.map(function (n) { return nn.text(n); }).join("|"); }
function ov(text) { return nn.find(-1, function (n) { return n.tag === "nn-overlay" && nn.text(n).indexOf(text) >= 0; }); }
function step(name, fn) { return { name: name, run: function () { try { fn(); } catch (e) { nn.check(false, name + " THREW " + e + "\n" + (e && e.stack)); } } }; }
function nocrash(id) { var t = nn.text(box(id)); nn.check(t.indexOf("CRASH:") < 0, id + " renders: " + t.slice(0, 120)); return t.indexOf("CRASH:") < 0; }

globalThis.__scenario = [
  step("mount", function () { __nnMountIsland(-1, LAB, "default", "{}"); nn.check(!!box("log"), "mounted"); }),
  step("controlled ModalOverlay (shadcn's <Dialog isOpen>): slot=close closes", function () {
    nn.tap(nn.byText(box("controlled-overlay").id, "Open shadcn-like"));
    var o = ov("Close X");
    nn.check(o && o.props.open === true && log() === "log:none", "open");
    nn.tap(nn.byText(o.id, "Close X"));
    nn.check(log() === "log:ov false", "slot=close in a controlled ModalOverlay calls onOpenChange(false): " + log());
    o = ov("Close X");
    if (o && o.props.open) { dispatch(o, "onDismiss", { reason: "outside-press" }); nn.check(log() === "log:ov false", "outside press closes: " + log()); }
    o = ov("Close X"); if (o) dispatch(o, "onClosed");
  }),
  step("controlled DialogTrigger", function () {
    nn.tap(nn.byText(box("controlled-trigger").id, "Trigger 2"));
    nn.check(log() === "log:dt true", "trigger → onOpenChange(true): " + log());
    var o = ov("Close 2");
    nn.check(o && o.props.open === true, "open");
    if (o) { nn.tap(nn.byText(o.id, "Close 2")); nn.check(log() === "log:dt false", "close: " + log()); o = ov("Close 2"); if (o) dispatch(o, "onClosed"); }
  }),
  step("isRequired: native validation by default (React Aria's validationBehavior)", function () {
    var b = box("required");
    var input = nn.find(b.id, function (n) { return n.tag === "input" && n.props.type !== "hidden"; });
    nn.check(input.props.required === true, "TextField isRequired → <input required> (validationBehavior defaults to native): " + input.props.required + " aria-required=" + input.props["aria-required"]);
  }),
  step("Select: selectedKey, SelectValue render fn, Text slots in items", function () {
    if (!nocrash("select-text-slots")) return;
    var b = box("select-text-slots");
    nn.check(nn.text(b).indexOf("sv:Read") >= 0, "SelectValue render function: " + nn.text(b).slice(0, 80));
    var w = roles(b, "option")[1];
    nn.tap(w);
    nn.check(log() === "log:perm write", "onSelectionChange: " + log());
  }),
  step("Menu items with Text slots + Keyboard", function () {
    if (!nocrash("menu-text-slots")) return;
    var b = box("menu-text-slots");
    nn.tap(nn.byText(b.id, "Actions"));
    var items = roles(b, "menuitem");
    nn.check(items.length === 2 && items[0].props.label === "Copy", "items with textValue label: " + items.length + " " + (items[0] && items[0].props.label));
    nn.tap(items[1]); nn.check(log() === "log:act paste", "onAction: " + log());
  }),
  step("ListBox with Text slots inside a Dialog popover", function () {
    if (!nocrash("dialog-menu-text-slots")) return;
    nn.tap(nn.byText(box("dialog-menu-text-slots").id, "Open picker"));
    var t = nn.text(box("dialog-menu-text-slots"));
    nn.check(t.indexOf("CRASH:") < 0 && t.indexOf("Admin") >= 0, "opens with its items: " + t.slice(0, 160));
  }),
  step("sections (static + items)", function () {
    if (!nocrash("sections")) return;
    var b = box("sections");
    // real React Aria (react-dom/server): Veg, Kale, Meat: a section's `items` without a render function show nothing
    nn.check(names(roles(b, "option")) === "Kale" && nn.text(b) === "VegKaleMeat", "options: " + names(roles(b, "option")) + " / text " + nn.text(b));
  }),
  step("useListData + dynamic ListBox", function () {
    if (!nocrash("listdata")) return;
    var b = box("listdata");
    nn.check(names(roles(b, "option")) === "Aa|Bb|Cc", "3 items");
    nn.tap(roles(b, "option")[2]); nn.check(log() === "log:dyn c", "select: " + log());
    nn.tap(nn.byText(b.id, "Remove b"));
    nn.check(names(roles(box("listdata"), "option")) === "Aa|Cc", "after remove: " + names(roles(box("listdata"), "option")));
    nn.check(roles(box("listdata"), "option")[1].props["data-selected"] === "true", "c still selected");
  }),
  step("ComboBox allowsCustomValue", function () {
    if (!nocrash("combo-custom")) return;
    var input = nn.find(box("combo-custom").id, function (n) { return n.tag === "input"; });
    type(input, "zzz");
    nn.check(log() === "log:input zzz", "onInputChange: " + log());
    input = nn.find(box("combo-custom").id, function (n) { return n.tag === "input"; });
    dispatch(input, "onBlur", {});
    input = nn.find(box("combo-custom").id, function (n) { return n.tag === "input"; });
    nn.check(input.props.value === "zzz", "custom value kept on blur: " + input.props.value);
  }),
  step("controlled Disclosure / ToggleButton; disabled and read-only Switch", function () {
    if (!nocrash("controlled-bits")) return;
    var b = box("controlled-bits");
    nn.tap(nn.byText(b.id, "More")); nn.check(log() === "log:exp true", "disclosure: " + log());
    nn.tap(nn.byText(box("controlled-bits").id, "Pin")); nn.check(log() === "log:pin true", "toggle: " + log());
    roles(box("controlled-bits"), "switch").forEach(function (s) { if ((s.props.$events || []).indexOf("onClick") >= 0) nn.tap(s); });
    nn.check(log() === "log:pin true", "disabled / read-only switches do not change: " + log());
  }),
  step("RangeCalendar: two taps make a range", function () {
    if (!nocrash("range-calendar")) return;
    var cells = function () { return all(box("range-calendar"), function (n) { return n.props.role === "button" && /^\d+$/.test(nn.text(n)) && !n.props["data-outside-month"]; }); };
    var c = cells();
    nn.check(c.length >= 28, "cells: " + c.length);
    nn.tap(c.filter(function (x) { return nn.text(x) === "12"; })[0]);
    nn.tap(cells().filter(function (x) { return nn.text(x) === "16"; })[0]);
    nn.check(log() === "log:trip 2026-11-12..2026-11-16", "range: " + log());
    var sel = cells().filter(function (x) { return x.props["data-selected"] === "true"; });
    nn.check(sel.length === 5, "5 selected cells: " + sel.length);
  }),
  step("Calendar minValue / isDateUnavailable", function () {
    if (!nocrash("calendar-limits")) return;
    var cells = all(box("calendar-limits"), function (n) { return n.props.role === "button" && /^\d+$/.test(nn.text(n)) && !n.props["data-outside-month"]; });
    var c5 = cells.filter(function (x) { return nn.text(x) === "5"; })[0], c20 = cells.filter(function (x) { return nn.text(x) === "20"; })[0], c9 = cells.filter(function (x) { return nn.text(x) === "9"; })[0];
    nn.check(c5.props["data-disabled"] === "true" && c20.props["data-unavailable"] === "true", "5 disabled, 20 unavailable: " + c5.props["data-disabled"] + " " + c20.props["data-unavailable"]);
    [c5, c20].forEach(function (x) { if ((x.props.$events || []).indexOf("onClick") >= 0) nn.tap(x); });
    nn.check(log().indexOf("appt") < 0, "not selectable: " + log());
    nn.tap(c9); nn.check(log() === "log:appt 2026-11-09", "9 selects: " + log());
  }),
  step("Slider min/max/step + default SliderOutput", function () {
    if (!nocrash("slider-steps")) return;
    var b = box("slider-steps");
    var s = nn.find(b.id, function (n) { return n.props.$nnSlider; });
    nn.check(s.props.$nnSlider.min === 0 && s.props.$nnSlider.max === 10 && s.props.$nnSlider.step === 2, "native slider: " + JSON.stringify(s.props.$nnSlider));
    nn.check(nn.text(b).indexOf("Volume4") >= 0, "output: " + nn.text(b));
    dispatch(s, "onValueChange", { value: [8], index: 0 });
    nn.check(log() === "log:vol 8", "onChange gets a number: " + log());
  }),
  step("MenuTrigger trigger=contextMenu: Base UI's context-menu protocol (native long-press), an item acts and closes", function () {
    var o = ov("Forward");
    nn.check(o && o.props.kind === "context-menu" && o.props.modal === false && o.props.open === false, "a closed, non-modal context-menu overlay: " + JSON.stringify(o && { kind: o.props.kind, modal: o.props.modal, open: o.props.open }));
    var t = all(box("ctx"), function (n) { return n.props.role === "button"; })[0];
    nn.check(t && t.props.$nnTrigger === o.props.for && t.props.$nnPart === "trigger", "the Pressable's element is its trigger: " + JSON.stringify(t && { trigger: t.props.$nnTrigger, part: t.props.$nnPart }));
    dispatch(o, "onOpenChange", { open: true });
    o = ov("Forward");
    nn.check(o.props.open === true, "native's long-press opens it");
    nn.tap(nn.byText(o.id, "Back"));
    nn.check(log() === "log:ctx back" && ov("Forward").props.open === false, "onAction + closed: " + log());
  }),
];
