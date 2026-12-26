// The UI SDK shims (src/runtime/shims/ui-sdk) in JavaScriptCore, driven the way native drives them: taps (onClick),
// the nn-overlay's native events (onDismiss, onClosed).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function overlays() {
  var out = [];
  (function walk(n) {
    if (n.tag === "nn-overlay") out.push(n);
    (n.children || []).forEach(walk);
  })(nn.tree(-1));
  return out;
}
function overlay(kind, i) { return overlays().filter(function (o) { return o.props.kind === kind; })[i || 0]; }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "log"; })); }
function slot(root, s, text) { return nn.find(typeof root === "number" ? root : root.id, function (n) { return n.props["data-slot"] === s && (!text || nn.text(n).indexOf(text) >= 0); }); }
function part(root, p) { return nn.find(root.id, function (n) { return n.props.$nnPart === p; }); }

globalThis.__scenario = [
  {
    name: "mount: data-slot on every part, menus and selects kept mounted, dialogs not",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(slot(-1, "slider-control").props.$nnSlider.thumbAlignment === "edge", "generated slider uses edge travel");
      nn.check(nn.find(-1, n => n.props["data-testid"] === "center").props.$nnSlider.thumbAlignment === "center", "default stays centered");
      nn.check(slot(-1, "slider-indicator").props.$nnOrigin === -10, "edge fill uses the track minimum, independent of thumb width");
      nn.check(nn.find(-1, n => n.props["data-testid"] === "pair").props.$nnOrigin === 0, "range fill uses track percentages too");
      nn.check(!overlay("dialog"), "a closed dialog renders no nn-overlay");
      var t = slot(-1, "dialog-trigger");
      nn.check(t && nn.text(t) === "Open dialog" && t.props["data-closed"] === "" && t.props["data-open"] === undefined && t.props.$nnTrigger,
        "trigger: data-slot, data-closed, function children of its state: " + JSON.stringify(t && t.props));
      var menu = overlay("menu");
      nn.check(menu && menu.props.open === false && slot(menu, "menu-item", "Undo"), "menu kept mounted closed with its items");
      var sc = nn.text(slot(menu, "menu-shortcut"));
      nn.check(sc === (/iP(hone|ad|od)|Mac/.test(navigator.userAgent || "") ? "⌘Z" : "Ctrl+Z"), "an item's shortcut shows as text: " + sc);
      var st = slot(-1, "select-trigger");
      nn.check(st && st.props.role === "combobox" && nn.text(st) === "Pro", "select trigger shows the label from `items`: " + nn.text(st));
      nn.check(nn.find(-1, function (n) { return n.tag === "input" && n.props.type === "hidden" && n.props.name === "plan" && n.props.value === "pro"; }), "hidden input");
    },
  },
  {
    name: "dialog: opens, backdrop inside its nn-overlay, Close value is details.returnValue, a native dismissal is outside-press",
    run: function () {
      nn.tap(slot(-1, "dialog-trigger"));
      var d = overlay("dialog");
      nn.check(d && d.props.open === true, "open");
      nn.check(nn.text(slot(-1, "dialog-trigger")) === "Viewing" && slot(-1, "dialog-trigger").props["data-open"] === "", "trigger state open");
      var popup = part(d, "popup"), bd = part(d, "backdrop");
      nn.check(popup.props["data-slot"] === "dialog-content" && popup.props.className === "content dialog" && popup.props["data-presentation"] === "dialog" && popup.props.role === "dialog",
        "content: " + JSON.stringify(popup.props));
      nn.check(!popup.props.$nnInitialFocus, "a direct touch keeps focus on the popup");
      nn.check(bd && bd.props["data-slot"] === "dialog-backdrop" && bd.props.className === "bd", "the sibling Backdrop is drawn in the overlay: " + JSON.stringify(bd && bd.props));
      nn.tap(slot(d, "dialog-close"));
      nn.check(log() === "log:dialog false close-press save", "Close: " + log());
      dispatch(d, "onClosed");
      nn.check(!overlay("dialog"), "closed: unmounted");
      nn.tap(slot(-1, "dialog-trigger"));
      dispatch(overlay("dialog"), "onDismiss", { reason: "outside-press" });
      nn.check(log() === "log:dialog false outside-press -", "native dismissal: " + log());
      dispatch(overlay("dialog"), "onClosed");
    },
  },
  {
    name: "a controlled dialog selects its text on open and after outside dismissal",
    run: function () {
      for (var i = 0; i < 2; i++) {
        nn.tap(nn.byText(-1, "Rename"));
        var d = overlay("dialog");
        nn.check(part(d, "popup").props.$nnInitialFocus === "select", "select the title on opening " + (i + 1));
        dispatch(d, "onDismiss", { reason: "outside-press" });
        dispatch(d, "onClosed");
      }
    },
  },
  {
    name: "presentation sheet: data-native-overlay sheet and data-presentation; alert dialog not dismissible",
    run: function () {
      nn.tap(nn.byText(-1, "Open sheet"));
      var sheet = overlay("dialog").props;
      nn.check(sheet.dismissible === false && sheet.swipeDismissible === true, "closeOnOutsidePress=false still allows a swipe");
      var popup = part(overlay("dialog"), "popup");
      nn.check(popup.props["data-native-overlay"] === "sheet" && popup.props["data-presentation"] === "sheet", "sheet: " + JSON.stringify(popup.props));
      nn.tap(nn.byText(-1, "Delete"));
      var a = overlay("dialog", 1) || overlay("alert-dialog");
      var alert = overlays().filter(function (o) { return o.props.alert; })[0];
      nn.check(alert && alert.props.dismissible === false && part(alert, "popup").props.role === "alertdialog", "alert: " + JSON.stringify(alert && alert.props));
    },
  },
  {
    name: "popover: a trigger handler's preventDefault skips its own; placement props (start → left)",
    run: function () {
      nn.tap(slot(-1, "popover-trigger"));
      nn.check(!overlay("popover"), "prevented: stays closed");
    },
  },
  {
    name: "menu: onAction with the item's value; onSelect preventDefault keeps it open; checkbox and radio items; submenu",
    run: function () {
      var menu = overlay("menu");
      nn.tap(slot(-1, "menu-trigger"));
      nn.check(overlay("menu").props.open === true, "open");
      var pressed = slot(menu, "menu-item", "Keep"), focus, op = __nn.formOp;
      __nn.formOp = function (name, id) { if (name === "focus") focus = id; return op ? op.apply(this, arguments) : ""; };
      dispatch(pressed, "onPointerDown", { pointerType: "touch", buttons: 1 });
      __nn.formOp = op;
      nn.check(pressed.props.tabIndex === -1 && focus === pressed.id, "pressed menu item takes focus without adding a Tab stop");
      nn.tap(slot(menu, "menu-item", "Keep"));
      nn.check(overlay("menu").props.open === true && !log().startsWith("log:action keep"), "onSelect prevented: open, no action: " + log());
      nn.tap(slot(menu, "menu-checkbox-item", "Wrap"));
      nn.check(log() === "log:checked wrap true" && slot(overlay("menu"), "menu-checkbox-item").props["data-checked"] === "" && slot(overlay("menu"), "menu-item-indicator"),
        "checkbox: " + log());
      nn.tap(slot(menu, "menu-radio-item", "Large"));
      nn.check(slot(overlay("menu"), "menu-radio-item", "Large").props.checked === true && slot(overlay("menu"), "menu-radio-item", "Small").props.checked === false, "radio");
      var sub = overlays().filter(function (o) { return o.props.kind === "menu" && o.props.nested; })[0];
      var st = nn.find(menu.id, function (n) { return n.props["aria-haspopup"] === "menu" && !!n.props.$nnTrigger; });
      nn.check(st && st.props["data-slot"] === "menu-trigger", "a sub-menu's trigger is UI SDK's menu-trigger part: " + JSON.stringify(st && st.props));
      nn.check(sub && st.props.$nnTrigger === sub.props.for && part(sub, "positioner").props.side === "right", "submenu: its own overlay beside its trigger");
      nn.check(part(sub, "positioner").props.style?.zIndex > 50, "a nested popup paints over a z-50 sheet");
      var g = slot(menu, "menu-group"), gl = slot(menu, "menu-group-label");
      nn.check(g && gl && g.props.role === "group" && g.props["aria-labelledby"] === gl.props.id && gl.props.id, "a group is named by its label: " + JSON.stringify(g && g.props) + " " + JSON.stringify(gl && gl.props));
      nn.tap(slot(menu, "menu-item", "Undo"));
      var selection = () => nn.text(nn.find(-1, n => n.props["data-testid"] === "selection"));
      nn.check(selection() === "touch", "onSelect touch: " + selection());
      nn.check(log() === "log:action undo touch" && overlay("menu").props.open === false, "onAction(undo), closed: " + log());
      nn.tap(slot(-1, "menu-trigger"));
      dispatch(slot(overlay("menu"), "menu-item", "Undo"), "onClick", { detail: 0 });
      nn.check(selection() === "keyboard" && log() === "log:action undo keyboard", "keyboard activation: " + log());
    },
  },
  {
    name: "select: choosing an item sets the value and closes; drawer detents; toast",
    run: function () {
      var sel = overlay("select");
      nn.tap(slot(-1, "select-trigger"));
      function checkChoice(label) {
        var item = slot(sel, "select-item", label);
        nn.check(item.props.checked && item.props["data-highlighted"] === undefined, label + " should be checked without a highlight");
      }
      checkChoice("Pro");
      nn.tap(slot(sel, "select-item", "Free"));
      nn.check(log() === "log:plan free" && nn.text(slot(-1, "select-trigger")) === "Free" && overlay("select").props.open === false, "select: " + log());
      nn.tap(slot(-1, "select-trigger"));
      checkChoice("Free");
      nn.tap(slot(sel, "select-item", "Free"));
      nn.tap(slot(-1, "drawer-trigger"));
      var dr = overlay("drawer");
      nn.check(dr.props.dismissible === false && dr.props.swipeDismissible === false, "dismissible=false blocks both gestures");
      nn.check(dr && JSON.stringify(dr.props.snapPoints) === '["0.5","1"]' && dr.props.snapPoint === "0.5", "drawer detents: " + JSON.stringify(dr && dr.props));
      nn.tap(nn.byText(-1, "Toast"));
      var toaster = nn.find(-1, function (n) { return n.tag === "nn-toaster"; });
      var card = toaster && slot(toaster, "toast");
      nn.check(card && card.props.$nnToast && nn.text(card) === "Saved" && card.props["data-front"] === "", "toast card in the nn-toaster: " + JSON.stringify(card && card.props));
      nn.check(card.props.style?.listStyleType === "none", "toast has no list marker without an ol");
      nn.check(slot(toaster, "toast-region"), "the region element");
    },
  },
];
