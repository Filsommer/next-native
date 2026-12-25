// Skeptic lab driver: documented react-aria-components behaviour, checked against the shim in JavaScriptCore.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function box(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function all(root, pred) { var out = []; (function walk(n) { if (n.tag && n.tag !== "#text" && pred(n)) out.push(n); (n.children || []).forEach(walk); })(nn.tree(root.id)); return out; }
function roles(root, r) { return all(root, function (n) { return n.props.role === r; }); }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(box("log")); }
function type(input, text) { __test.setValue(input.id, text); dispatch(input, "onChange", {}); }
function names(list) { return list.map(function (n) { return nn.text(n); }).join("|"); }
function step(name, fn) { return { name: name, run: function () { try { fn(); } catch (e) { nn.check(false, name + " THREW " + e + "\n" + (e && e.stack)); } } }; }

globalThis.__scenario = [
  step("mount", function () {
    __nnMountIsland(-1, LAB, "default", "{}");
    nn.check(!!box("log"), "mounted: " + nn.text(-1).slice(0, 80));
  }),
  step("ComboBox defaultItems + ListBox render function (docs: dynamic collections)", function () {
    var b = box("combo-default-items");
    var opts = roles(b, "option");
    nn.check(opts.length === 3, "combo defaultItems: 3 options, got " + opts.length + " [" + names(opts) + "]");
    var input = nn.find(b.id, function (n) { return n.tag === "input"; });
    type(input, "ca");
    opts = roles(box("combo-default-items"), "option");
    nn.check(names(opts) === "Cat", "combo defaultItems filtered by 'ca': [" + names(opts) + "]");
    if (opts[0]) { nn.tap(opts[0]); nn.check(log() === "log:animal 2", "combo defaultItems choose → key 2: " + log()); }
  }),
  step("ComboBox controlled items (app's own fuzzy filter): the shim must not filter again", function () {
    var b = box("combo-controlled-items");
    var opts = roles(b, "option");
    nn.check(opts.length === 3, "combo items: 3 options, got " + opts.length);
    var input = nn.find(b.id, function (n) { return n.tag === "input"; });
    type(input, "nxt");
    opts = roles(box("combo-controlled-items"), "option");
    nn.check(names(opts) === "Next.js|Nuxt.js", "combo controlled items after 'nxt' (fuzzy): [" + names(opts) + "]");
  }),
  step("ComboBox with ListBox items", function () {
    var b = box("combo-listbox-items");
    var opts = roles(b, "option");
    nn.check(opts.length === 3, "combo listbox items: 3 options, got " + opts.length);
    var input = nn.find(b.id, function (n) { return n.tag === "input"; });
    type(input, "rem");
    opts = roles(box("combo-listbox-items"), "option");
    nn.check(names(opts) === "Remix", "filtered: [" + names(opts) + "]");
    if (opts[0]) { nn.tap(opts[0]); nn.check(log() === "log:fw remix", "chosen: " + log()); }
  }),
  step("Table selection: Checkbox slot=selection, select all, useTableOptions", function () {
    var b = box("table-selection");
    nn.check(nn.text(box("table-options")) === "mode:multiple", "useTableOptions().selectionMode: " + nn.text(box("table-options")));
    var cbs = roles(b, "checkbox");
    nn.check(cbs.length === 3, "3 selection checkboxes: " + cbs.length);
    var rowA = roles(b, "row").filter(function (r) { return nn.text(r).indexOf("Alpha") >= 0; })[0];
    nn.check((rowA.props.$events || []).indexOf("onClick") >= 0, "row pressable");
    nn.tap(rowA);
    nn.check(log() === "log:rows a", "row press selects: " + log());
    cbs = roles(box("table-selection"), "checkbox");
    nn.check(cbs[1].props["aria-checked"] === true, "row a's selection checkbox follows the row: aria-checked=" + cbs[1].props["aria-checked"]);
    nn.tap(cbs[0]);
    nn.check(log() === "log:rows all" || log() === "log:rows a,b", "header checkbox selects all: " + log());
  }),
  step("Forms: server validationErrors, isInvalid FieldError, validate()", function () {
    var b = box("form-errors");
    var t = nn.text(b);
    nn.check(t.indexOf("Sorry, this username is taken.") >= 0, "Form validationErrors → FieldError: " + t);
    nn.check(t.indexOf("Bad email") >= 0, "isInvalid FieldError children");
    nn.check(t.indexOf("Too short") >= 0, "validate() with validationBehavior=aria shows its error: " + t);
    var inputs = all(b, function (n) { return n.tag === "input"; });
    nn.check(inputs[1].props["aria-invalid"] === true || inputs[1].props["aria-invalid"] === "true", "invalid input aria-invalid: " + inputs[1].props["aria-invalid"]);
    nn.check(!!inputs[1].props["aria-describedby"], "description id on the input: " + inputs[1].props["aria-describedby"]);
  }),
  step("RadioGroup", function () {
    var b = box("radio");
    var rs = roles(b, "radio");
    nn.check(rs.length === 2 && rs[1].props["data-selected"] === "true", "default b selected");
    nn.tap(rs[0]);
    nn.check(log() === "log:radio a", "onChange: " + log());
    var hidden = all(box("radio"), function (n) { return n.tag === "input" && n.props.type === "hidden"; });
    nn.check(hidden.length === 1 && hidden[0].props.value === "a" && hidden[0].props.name === "size", "form value: " + JSON.stringify(hidden.map(function (h) { return h.props; })));
  }),
  step("ListBox multiple selection + disabledKeys + empty state", function () {
    var b = box("listbox-multi");
    var o = roles(b, "option");
    nn.tap(o[0]); nn.tap(roles(box("listbox-multi"), "option")[2]);
    nn.check(log() === "log:tops ham,corn", "multi select: " + log());
    var olive = roles(box("listbox-multi"), "option")[1];
    if ((olive.props.$events || []).indexOf("onClick") >= 0) nn.tap(olive);
    nn.check(log() === "log:tops ham,corn" && olive.props["data-disabled"] === "true", "disabled key: " + log() + " " + olive.props["data-disabled"]);
    nn.check(nn.text(box("listbox-empty")).indexOf("No results found.") >= 0, "renderEmptyState: " + nn.text(box("listbox-empty")));
  }),
  step("Menu multiple selection (controlled), section header, disabled item", function () {
    var b = box("menu-multi");
    nn.tap(nn.byText(b.id, "Format"));
    var ov = nn.find(b.id, function (n) { return n.tag === "nn-overlay"; }) || nn.find(-1, function (n) { return n.tag === "nn-overlay" && nn.text(n).indexOf("Bold") >= 0; });
    nn.check(ov && ov.props.open === true, "menu open");
    var items = all(ov, function (n) { return n.props.role === "menuitemcheckbox"; });
    nn.check(items.length === 3 && items[0].props.checked === true && items[0].props["aria-checked"] === true, "3 checkbox items, Bold checked: " + items.length);
    nn.tap(items[1]);
    nn.check(log() === "log:fmt bold,italic", "toggle italic: " + log());
    ov = nn.find(-1, function (n) { return n.tag === "nn-overlay" && nn.text(n).indexOf("Bold") >= 0; });
    nn.check(ov.props.open === true, "multiple selection keeps the menu open");
    items = all(ov, function (n) { return n.props.role === "menuitemcheckbox"; });
    if ((items[2].props.$events || []).indexOf("onClick") >= 0) nn.tap(items[2]);
    nn.check(log() === "log:fmt bold,italic", "disabled item ignored: " + log());
    dispatch(ov, "onDismiss", { reason: "outside-press" });
  }),
  step("Tabs: disabledKeys default selection, controlled, items", function () {
    var b = box("tabs");
    var t = nn.text(b);
    nn.check(t.indexOf("P-two") >= 0 && t.indexOf("P-one") < 0, "first enabled tab's panel: " + t);
    nn.check(t.indexOf("CP-two") >= 0 && t.indexOf("CP-one") < 0, "controlled selectedKey=two: " + t);
    var tabs = roles(b, "tab");
    nn.check(tabs.length === 5, "5 tabs: " + tabs.length);
    var cone = tabs.filter(function (x) { return nn.text(x) === "C-One"; })[0];
    nn.tap(cone);
    nn.check(log() === "log:tab one" && nn.text(box("tabs")).indexOf("CP-one") >= 0, "controlled switch: " + log());
  }),
  step("ToggleButtonGroup single", function () {
    var b = box("toggle-group");
    var bs = all(b, function (n) { return n.tag === "button"; });
    nn.check(bs[0].props["data-selected"] === "true", "left selected by default");
    nn.tap(bs[1]);
    nn.check(log() === "log:align right", "onSelectionChange: " + log());
  }),
  step("Select: dynamic ListBox items, defaultValue shows in SelectValue, form value", function () {
    var b = box("select-dynamic");
    var v = nn.find(b.id, function (n) { return n.props.className === "react-aria-SelectValue"; });
    nn.check(nn.text(v) === "Cat", "SelectValue of defaultValue 2: " + nn.text(v));
    var hidden = all(b, function (n) { return n.tag === "input" && n.props.type === "hidden"; });
    nn.check(hidden.length === 1 && hidden[0].props.value === "2", "hidden form field: " + JSON.stringify(hidden.map(function (h) { return h.props; })));
    var dog = roles(b, "option").filter(function (o) { return nn.text(o) === "Dog"; })[0];
    nn.tap(dog);
    nn.check(log() === "log:pet 3", "onChange key 3 (number): " + log());
  }),
  step("Modal controlled without a trigger; Dialog children function close", function () {
    var b = box("modal-controlled");
    nn.tap(nn.byText(b.id, "Open controlled"));
    var ov = nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.kind === "dialog"; });
    nn.check(ov && ov.props.open === true, "controlled modal open");
    nn.check(ov && ov.props.dismissible === false, "Modal default isDismissable=false: " + (ov && ov.props.dismissible));
    nn.tap(nn.byText(ov.id, "Done"));
    nn.check(log() === "log:modal false", "close() from the Dialog's render function: " + log());
    ov = nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.kind === "dialog"; });
    if (ov) dispatch(ov, "onClosed");
  }),
  step("DialogTrigger + Popover + Dialog", function () {
    var b = box("popover-dialog");
    nn.tap(nn.byText(b.id, "Help"));
    var ov = nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.kind === "popover" && nn.text(n).indexOf("Help title") >= 0; });
    nn.check(ov && ov.props.open === true, "popover open");
    nn.tap(nn.byText(ov.id, "Got it"));
    ov = nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.kind === "popover" && nn.text(n).indexOf("Help title") >= 0; });
    nn.check(!ov || ov.props.open === false, "close() closes the popover");
    if (ov) dispatch(ov, "onClosed");
  }),
  step("DisclosureGroup: one expanded at a time", function () {
    var b = box("disclosure-group");
    var ps = all(b, function (n) { return n.props.className === "react-aria-DisclosurePanel"; });
    nn.check(!ps[0].props.hidden && ps[1].props.hidden === true, "defaultExpandedKeys one");
    nn.tap(nn.byText(b.id, "D-Two"));
    var ds = all(box("disclosure-group"), function (n) { return n.props.className === "react-aria-Disclosure"; });
    nn.check(ds[0].props["data-expanded"] === undefined && ds[1].props["data-expanded"] === "true", "two expanded, one collapsed: " + ds[0].props["data-expanded"] + "/" + ds[1].props["data-expanded"]);
  }),
  step("Slider range: two thumbs, SliderOutput render function, onChangeEnd", function () {
    var b = box("slider-range");
    var t = nn.text(b);
    nn.check(t.indexOf("20 to 60") >= 0, "SliderOutput: " + t);
    var s = nn.find(b.id, function (n) { return n.props.$nnSlider; });
    nn.check(s && s.props.$nnSlider.values.join(",") === "20,60", "native slider values: " + JSON.stringify(s && s.props.$nnSlider));
    var thumbs = all(b, function (n) { return n.props.$nnPart === "slider-thumb"; });
    nn.check(thumbs.length === 2, "2 thumbs: " + thumbs.length);
    if (s) {
      dispatch(s, "onValueChange", { value: [20, 80], index: 1 });
      nn.check(nn.text(box("slider-range")).indexOf("20 to 80") >= 0, "output follows: " + nn.text(box("slider-range")));
      dispatch(s, "onValueCommitted", { value: [20, 80], index: 1 });
      dispatch(s, "onValueCommit", { value: [20, 80], index: 1 });
      nn.check(log() === "log:range 20-80", "onChangeEnd: " + log() + " events " + JSON.stringify(s.props.$events));
    }
  }),
  step("Breadcrumbs items + onAction", function () {
    var b = box("breadcrumbs");
    var lis = all(b, function (n) { return n.tag === "li"; });
    nn.check(lis.length === 3 && lis[2].props["data-current"] === "true", "3 crumbs, last current");
    var home = nn.byText(b.id, "Home");
    nn.check(!!home, "Home crumb pressable");
    if (home) { nn.tap(home); nn.check(log() === "log:crumb home", "onAction: " + log()); }
  }),
  step("TagGroup remove", function () {
    var b = box("tags");
    var rm = all(b, function (n) { return n.tag === "button"; });
    nn.check(rm.length === 2, "remove buttons: " + rm.length);
    nn.tap(rm[1]);
    nn.check(log() === "log:remove travel", "onRemove: " + log());
  }),
  step("SearchField: typing, submit, clear", function () {
    var b = box("search");
    var input = nn.find(b.id, function (n) { return n.tag === "input"; });
    nn.check(input.props.type === "search", "type=search");
    type(input, "cats");
    dispatch(nn.find(box("search").id, function (n) { return n.tag === "input"; }), "onKeyDown", { key: "Enter" });
    nn.check(log() === "log:search cats", "onSubmit: " + log());
    nn.tap(nn.byText(box("search").id, "clear"));
    input = nn.find(box("search").id, function (n) { return n.tag === "input"; });
    nn.check(log() === "log:cleared" && input.props.value === "", "clear: " + log() + " value=" + input.props.value);
  }),
  step("CheckboxGroup, indeterminate, controlled Switch", function () {
    var b = box("checkbox-group");
    var cbs = roles(b, "checkbox");
    nn.check(cbs[0].props["data-selected"] === "true" && cbs[2].props["aria-checked"] === "mixed" && cbs[2].props["data-indeterminate"] === "true", "defaults");
    nn.tap(cbs[1]);
    nn.check(log() === "log:cbg a,b", "group onChange: " + log());
    nn.tap(roles(box("checkbox-group"), "switch")[0]);
    nn.check(log() === "log:switch true" && roles(box("checkbox-group"), "switch")[0].props["data-selected"] === "true", "switch: " + log());
  }),
  step("Calendar: heading, a date tap, next month", function () {
    var b = box("calendar");
    var t = nn.text(b);
    nn.check(t.indexOf("November 2026") >= 0, "heading: " + t.slice(0, 60));
    var cells = all(b, function (n) { return n.props.className === "react-aria-CalendarCell" || (n.props.role === "button" && /^\d+$/.test(nn.text(n))); });
    var c15 = cells.filter(function (c) { return nn.text(c) === "15" && !c.props["data-outside-month"]; })[0];
    nn.check(!!c15, "cell 15 found among " + cells.length);
    var sel = cells.filter(function (c) { return c.props["data-selected"] === "true"; });
    nn.check(sel.length === 1 && nn.text(sel[0]) === "10", "10 selected by default: " + names(sel));
    if (c15) { nn.tap(c15); nn.check(log() === "log:date 2026-11-15", "onChange: " + log()); }
    nn.tap(nn.byText(box("calendar").id, "next"));
    nn.check(nn.text(box("calendar")).indexOf("December 2026") >= 0, "next month: " + nn.text(box("calendar")).slice(0, 60));
  }),
  step("Link + RouterProvider, pending and disabled buttons", function () {
    var b = box("links");
    var a = nn.find(b.id, function (n) { return n.tag === "a"; });
    nn.check(a && a.props.href === "/somewhere", "link href");
    nn.tap(a);
    nn.check(log() === "log:nav /somewhere", "router navigate: " + log());
    var bs = all(b, function (n) { return n.tag === "button"; });
    bs.forEach(function (x) { if ((x.props.$events || []).indexOf("onClick") >= 0) nn.tap(x); });
    nn.check(log() === "log:nav /somewhere", "pending / disabled buttons do not press: " + log());
    nn.check(bs[0].props["data-pending"] === "true" && bs[1].props.disabled === true, "pending/disabled attrs");
  }),
  step("ProgressBar / Meter render props", function () {
    var t = nn.text(box("ranges"));
    nn.check(t.indexOf("pb:30:30%") >= 0, "progress: " + t);
    nn.check(t.indexOf("mt:75:3") >= 0, "meter: " + t);
  }),
  step("Autocomplete filters a Menu", function () {
    var b = box("autocomplete");
    type(nn.find(b.id, function (n) { return n.tag === "input"; }), "file");
    var items = roles(box("autocomplete"), "menuitem");
    nn.check(names(items) === "New file|Open file", "filtered: [" + names(items) + "]");
    nn.tap(items[1]);
    nn.check(log() === "log:cmd open", "onAction: " + log());
  }),
];
