// The react-aria-components shims (src/runtime/shims/react-aria) in JavaScriptCore, driven the way native drives them:
// taps (onClick), the nn-overlay's native events (onDismiss, onClosed, onOpened), input changes.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function overlays() {
  var out = [];
  (function walk(n) { if (n.tag === "nn-overlay") out.push(n); (n.children || []).forEach(walk); })(nn.tree(-1));
  return out;
}
function overlay(kind) { return overlays().filter(function (o) { return o.props.kind === kind; })[0]; }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "log"; })); }
function part(root, p) { return nn.find(root.id, function (n) { return n.props.$nnPart === p; }); }
function byRole(r, label) { return nn.find(-1, function (n) { return n.props.role === r && (!label || nn.text(n).indexOf(label) >= 0); }); }

globalThis.__scenario = [
  {
    name: "mount: React Aria's classes and data attributes; menus and selects keep their parts mounted, dialogs do not",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var b = nn.byText(-1, "Press me");
      nn.check(b.tag === "button" && b.props.className === "idle" && b.props["data-rac"] === "" && b.props.type === "button", "Button: " + JSON.stringify(b.props));
      nn.check(!overlay("dialog"), "a closed dialog renders no nn-overlay");
      var menu = overlay("menu");
      nn.check(menu && menu.props.open === false, "menu kept mounted closed");
      var item = nn.find(menu.id, function (n) { return n.props.role === "menuitem" && nn.text(n) === "Profile"; });
      nn.check(item && item.props.role === "menuitem" && item.props.className === "react-aria-MenuItem", "menu item: " + JSON.stringify(item && item.props));
      var pos = part(menu, "positioner");
      nn.check(pos.props.side === "bottom" && pos.props.align === "start" && pos.props.sideOffset === 4, "placement → side/align: " + JSON.stringify(pos.props));
      var popup = part(menu, "popup");
      nn.check(popup.props["data-trigger"] === "MenuTrigger" && popup.props["data-placement"] === "bottom" && popup.props.style["--trigger-width"] === "var(--anchor-width)", "popover: " + JSON.stringify(popup.props));
      var trigger = nn.byText(-1, "Open menu");
      nn.check(trigger.props.$nnTrigger === menu.props.for && trigger.props["aria-haspopup"] === "true" && trigger.props["aria-expanded"] === false, "menu trigger: " + JSON.stringify(trigger.props));
      nn.check(nn.text(-1).indexOf("Pick a fruit") >= 0, "SelectValue shows the placeholder");
      var cb = byRole("checkbox");
      nn.check(cb.tag === "label" && cb.props["aria-checked"] === false && cb.props["data-selected"] === undefined && nn.text(cb) === "Unchecked", "checkbox: " + JSON.stringify(cb.props));
      var sw = byRole("switch");
      nn.check(sw.props["data-selected"] === "true", "Switch defaultSelected: data-selected=\"true\" (React Aria's value)");
      nn.check(nn.text(-1).indexOf("Panel A") >= 0 && nn.text(-1).indexOf("Panel B") < 0, "Tabs: the first tab's panel only");
      var tab = byRole("tab", "Tab A");
      nn.check(tab.props["data-selected"] === "true" && tab.props["aria-selected"] === true, "selected tab");
      var panel = nn.find(-1, function (n) { return n.props.className === "react-aria-DisclosurePanel"; });
      nn.check(panel && panel.props.hidden === true && panel.props.style["--disclosure-panel-height"] === "0px", "collapsed panel hidden: " + JSON.stringify(panel && panel.props));
      var slider = nn.find(-1, function (n) { return n.props.$nnSlider; });
      nn.check(slider && slider.props.$nnSlider.values[0] === 30 && slider.props.$nnPart === "slider-track", "slider control on the track (thumb inside): " + JSON.stringify(slider && slider.props.$nnSlider));
    },
  },
  {
    name: "Button: onPress on a tap; DialogTrigger opens a modal; slot=close closes it; native dismissal; closed unmounts",
    run: function () {
      nn.tap(nn.byText(-1, "Press me"));
      nn.check(log() === "log:pressed", "onPress: " + log());
      nn.tap(nn.byText(-1, "Open dialog"));
      var d = overlay("dialog");
      nn.check(d && d.props.open === true && log() === "log:dialog true", "opened: " + log());
      var vp = part(d, "viewport"), popup = part(d, "popup");
      nn.check(vp.props.className === "overlay" && vp.props["data-entering"] === "true" && popup.props.className === "modal", "ModalOverlay = viewport, Modal = popup, data-entering");
      nn.check(byRole("dialog").tag === "section", "Dialog's <section role=dialog>");
      var nested = nn.find(d.id, function (n) { return n.tag === "nn-overlay" && n.props.kind === "select"; });
      nn.check(nested.props.nested === d.props.for && part(nested, "positioner").props.style?.zIndex > 50, "nested Select clears its z-50 dialog");
      nn.check(!part(overlay("menu"), "positioner").props.style?.zIndex, "top-level menu keeps its stacking order");
      dispatch(d, "onOpened");
      nn.check(part(overlay("dialog"), "popup").props["data-entering"] === undefined, "data-entering until native reports the presentation ended");
      nn.tap(nn.byText(-1, "Close"));
      nn.check(overlay("dialog").props.open === false && part(overlay("dialog"), "popup").props["data-exiting"] === "true" && log() === "log:dialog false", "slot=close closes; data-exiting");
      dispatch(overlay("dialog"), "onClosed");
      nn.check(!overlay("dialog"), "unmounted once native reports closed");
      nn.tap(nn.byText(-1, "Open dialog"));
      dispatch(overlay("dialog"), "onDismiss", { reason: "outside-press" });
      nn.check(overlay("dialog").props.open === false, "isDismissable: an outside tap closes it");
      dispatch(overlay("dialog"), "onClosed");
    },
  },
  {
    name: "Menu: a tap opens it, an item runs onAction and closes it",
    run: function () {
      nn.tap(nn.byText(-1, "Open menu"));
      nn.check(overlay("menu").props.open === true, "menu open");
      nn.tap(nn.byText(overlay("menu").id, "Log out"));
      nn.check(log() === "log:action logout" && overlay("menu").props.open === false, "onAction(key), closed: " + log());
    },
  },
  {
    name: "Select: the trigger opens it, an item is chosen and SelectValue shows its content",
    run: function () {
      var sel = overlay("select");
      var trigger = nn.find(-1, function (n) { return n.props.$nnTrigger === sel.props.for && n.tag === "button"; });
      nn.check(trigger && trigger.props["aria-haspopup"] === "listbox", "select trigger: " + JSON.stringify(trigger && trigger.props));
      nn.tap(trigger);
      nn.check(overlay("select").props.open === true, "select open");
      var banana = nn.find(overlay("select").id, function (n) { return n.props.role === "option" && nn.text(n) === "Banana"; });
      nn.check(banana.props.role === "option" && banana.props["aria-selected"] === false, "unselected option");
      nn.check(byRole("option", "Apple").props.tabIndex === 0, "an explicit item tabIndex survives focus management");
      nn.tap(banana);
      nn.check(log() === "log:fruit banana" && overlay("select").props.open === false, "chosen: " + log());
      nn.check(nn.text(trigger.id === undefined ? -1 : nn.find(-1, function (n) { return n.props.className === "react-aria-SelectValue"; }).id) === "Banana", "SelectValue: Banana");
      var focused, op = __nn.formOp;
      __nn.formOp = function (name, id) { if (name === "focus") focused = id; return op ? op.apply(this, arguments) : ""; };
      try { nn.tap(trigger); } finally { __nn.formOp = op; }
      nn.check(focused === banana.id, "reopening the Select focuses its checked option");
      dispatch(overlay("select"), "onDismiss");
    },
  },
  {
    name: "controls: Checkbox render props and onChange, Tabs switch, Disclosure expands, slider follows native",
    run: function () {
      nn.tap(byRole("checkbox"));
      nn.check(byRole("checkbox").props["data-selected"] === "true" && nn.text(byRole("checkbox")) === "Checked" && log() === "log:checkbox true", "checkbox: " + log());
      nn.tap(byRole("tab", "Tab B"));
      nn.check(nn.text(-1).indexOf("Panel B") >= 0 && nn.text(-1).indexOf("Panel A") < 0, "Tab B's panel");
      nn.tap(nn.byText(-1, "Details"));
      var panel = nn.find(-1, function (n) { return n.props.className === "react-aria-DisclosurePanel"; });
      nn.check(!panel.props.hidden && panel.props.style["--disclosure-panel-height"] === "calc-size(auto, size)" && nn.byText(-1, "Details").props["aria-expanded"] === true, "expanded: " + JSON.stringify(panel.props));
      var slider = nn.find(-1, function (n) { return n.props.$nnSlider; });
      dispatch(slider, "onValueChange", { value: [64], index: 0 });
      var thumb = nn.find(-1, function (n) { return n.props.$nnPart === "slider-thumb"; });
      nn.check(thumb.props["aria-valuenow"] === 64 && thumb.props.style.left === "64%", "thumb follows: " + JSON.stringify(thumb.props.style));
    },
  },
  {
    name: "ComboBox: typing filters the list (React Aria's contains), a tap chooses and fills the input",
    run: function () {
      var input = nn.find(-1, function (n) { return n.tag === "input" && n.props.role === "combobox"; });
      __test.setValue(input.id, "nu");
      dispatch(input, "onChange", {});
      var pop = overlays().filter(function (o) { return o.props.kind === "popover"; })[0];
      nn.check(pop && pop.props.open === true && pop.props.modal === false, "typing opens the (non-modal) popover: " + JSON.stringify(pop && pop.props));
      var names = [];
      (function walk(n) { if (n.props && n.props.role === "option") names.push(nn.text(n)); (n.children || []).forEach(walk); })(nn.tree(pop.id));
      nn.check(names.join(",") === "Nuxt.js", "filtered: " + names.join(","));
      nn.tap(nn.byText(pop.id, "Nuxt.js"));
      input = nn.find(-1, function (n) { return n.tag === "input" && n.props.role === "combobox"; });
      nn.check(log() === "log:framework nuxt" && input.props.value === "Nuxt.js", "chosen: " + log() + " " + input.props.value);
    },
  },
];
