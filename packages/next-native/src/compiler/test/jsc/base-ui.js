// The @base-ui/react shims (src/runtime/shims/base-ui) in JavaScriptCore, driven the way native drives them: taps
// (onClick), the nn-overlay's native events (onDismiss, onClosed, onOpenChange).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
var S = {};

function overlays() {
  var out = [];
  (function walk(n) {
    if (n.tag === "nn-overlay") out.push(n);
    (n.children || []).forEach(walk);
  })(nn.tree(-1));
  return out;
}
function overlay(kind) { return overlays().filter(function (o) { return o.props.kind === kind; })[0]; }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "log"; })); }
function role(root, r, label) {
  return nn.find(root.id, function (n) { return n.props.role === r && (!label || nn.text(n).indexOf(label) >= 0); });
}

globalThis.__scenario = [
  {
    name: "mount: menus and selects keep their parts mounted, dialogs do not",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(!overlay("dialog"), "a closed dialog renders no nn-overlay");
      var menu = overlay("menu");
      nn.check(menu && menu.props.open === false && menu.props.for, "menu nn-overlay mounted closed, with its id: " + JSON.stringify(menu && menu.props));
      var trigger = nn.find(-1, function (n) { return n.props.$nnTrigger === menu.props.for; });
      nn.check(trigger && nn.text(trigger) === "Open menu", "the trigger carries $nnTrigger = the overlay's for");
      nn.check(role(menu, "menuitem", "Profile") && role(menu, "menuitemcheckbox", "Notify") && role(menu, "separator"), "menu roles and labels");
      nn.check(role(menu, "menuitem", "Billing").props.disabled === true, "disabled item");
      nn.check(nn.find(menu.id, function (n) { return n.props.$nnPart === "popup"; }), "popup part");
      var select = overlay("select");
      nn.check(select && nn.text(-1).indexOf("Banana") >= 0, "Select.Value shows the label of the default value (items prop)");
      nn.check(nn.find(-1, function (n) { return n.tag === "input" && n.props.type === "hidden" && n.props.name === "fruit" && n.props.value === "b"; }),
        "a named select submits its value through a hidden input");
      // Base UI: the trigger (and the Value) carry data-placeholder while nothing is selected (shadcn's
      // data-placeholder:text-muted-foreground is on the trigger)
      var ph = nn.find(-1, function (n) { return n.props.className === "ph-trigger"; });
      var chosen = nn.find(-1, function (n) { return n.props.$nnTrigger === select.props.for; });
      nn.check(ph && ph.props["data-placeholder"] === "" && nn.text(ph) === "Pick one", "an empty select's trigger has data-placeholder: " + JSON.stringify(ph && ph.props));
      nn.check(chosen && chosen.props["data-placeholder"] === undefined, "a chosen value's trigger has none");
    },
  },
  {
    name: "tooltip: a tap updates the closed popup and the native long press opens it",
    run: function () {
      var trigger = nn.byText(-1, "Session hours");
      var tip = overlay("tooltip");
      nn.check(!tip.props.open && trigger.props.$nnTrigger === tip.props.for, "closed tooltip anchored");
      nn.tap(trigger);
      tip = overlay("tooltip");
      nn.check(!tip.props.open && nn.text(tip) === "Session tap", "tap action and fresh content while closed");
      dispatch(tip, "onOpenChange", { open: true, reason: "trigger-press" });
      tip = overlay("tooltip");
      nn.check(tip.props.open && nn.byText(-1, "Session hours").props["data-popup-open"] === "", "long press opens");
      nn.check(nn.text(tip) === "Session tip true trigger-press", "open content follows its Root");
      dispatch(tip, "onOpenChange", { open: false, reason: "none" });
      tip = overlay("tooltip");
      nn.check(!tip.props.open && nn.text(tip) === "Session tip false none", "closed popup stays mounted");
    },
  },
  {
    name: "dialog: trigger opens, a native dismissal closes, closed unmounts",
    run: function () {
      nn.tap(nn.byText(-1, "Open dialog"));
      var d = overlay("dialog");
      nn.check(d && d.props.open === true && log() === "log:dialog true trigger-press", "open after the tap; onOpenChange(true, trigger-press): " + log());
      nn.check(!nn.find(d.id, function (n) { return n.props.$nnPart === "popup"; }).props.$nnInitialFocus, "direct touch focuses the popup");
      var events = d.props.$events || [];
      nn.check(["onDismiss", "onClosed", "onOpened", "onOpenChange"].every(function (e) { return events.indexOf(e) >= 0; }), "native events: " + events);
      nn.check(nn.find(d.id, function (n) { return n.props.$nnPart === "backdrop"; }) && nn.find(d.id, function (n) { return n.props.$nnPart === "popup" && n.props["data-open"] === ""; }),
        "backdrop and popup parts, data-open");
      var trigger = nn.byText(-1, "Open dialog");
      nn.check(trigger.props["data-popup-open"] === "" && trigger.props["aria-expanded"] === true, "trigger: data-popup-open, aria-expanded");
      nn.check(d.props.swipeDismissible == null && d.props.dismissible === true, "dialog sheets inherit dismissible for swipes");
      nn.check(dispatch(d, "onDismiss", { reason: "swipe" }) & 1, "onDismiss handled");
      d = overlay("dialog");
      nn.check(d && d.props.open === false && log() === "log:dialog false swipe", "closing (still mounted while native animates): " + log());
      dispatch(d, "onClosed");
      nn.check(!overlay("dialog"), "unmounted once native reports closed");
    },
  },
  {
    name: "dialog opened by a menu item focuses the first control without selecting its text",
    run: function () {
      nn.tap(nn.byText(-1, "Open menu"));
      nn.tap(nn.byText(overlay("menu").id, "Rename"));
      var d = overlay("dialog");
      var popup = nn.find(d.id, function (n) { return n.props.$nnPart === "popup"; });
      nn.check(popup.props.$nnInitialFocus === "first", "Rename should focus without selecting");
      dispatch(d, "onDismiss", { reason: "outside-press" });
      dispatch(d, "onClosed");
    },
  },
  {
    name: "dialog: Close button",
    run: function () {
      nn.tap(nn.byText(-1, "Open dialog"));
      nn.tap(nn.byText(overlay("dialog").id, "Close"));
      nn.check(overlay("dialog").props.open === false && log() === "log:dialog false close-press", log());
      dispatch(overlay("dialog"), "onClosed");
    },
  },
  {
    name: "dialog: Base UI's transition status, data-starting-style on the first frame after mounting",
    run: function () {
      nn.tap(nn.byText(-1, "Open dialog"));
      var d = overlay("dialog");
      var popup = nn.find(d.id, function (n) { return n.props.$nnPart === "popup"; });
      var backdrop = nn.find(d.id, function (n) { return n.props.$nnPart === "backdrop"; });
      nn.check(popup.props["data-starting-style"] === "" && backdrop.props["data-starting-style"] === "" && !popup.props["data-ending-style"],
        "popup and backdrop start with data-starting-style: " + JSON.stringify(popup.props));
    },
  },
  {
    name: "dialog: data-starting-style goes one animation frame later, data-ending-style while closing",
    run: function () {
      var d = overlay("dialog");
      var popup = nn.find(d.id, function (n) { return n.props.$nnPart === "popup"; });
      nn.check(popup.props["data-starting-style"] === undefined && popup.props["data-open"] === "", "after a frame: " + JSON.stringify(popup.props));
      nn.tap(nn.byText(d.id, "Close"));
      d = overlay("dialog");
      popup = nn.find(d.id, function (n) { return n.props.$nnPart === "popup"; });
      var backdrop = nn.find(d.id, function (n) { return n.props.$nnPart === "backdrop"; });
      nn.check(d.props.open === false && popup.props["data-ending-style"] === "" && popup.props["data-closed"] === ""
        && backdrop.props["data-ending-style"] === "", "closing: data-closed + data-ending-style until native reports closed");
      dispatch(d, "onClosed");
      nn.check(!overlay("dialog"), "unmounted once its exit animations ended (closed)");
    },
  },
  {
    name: "menu: a tap opens the popup, checkbox items toggle",
    run: function () {
      nn.tap(nn.byText(-1, "Open menu"));
      nn.check(overlay("menu").props.open === true, "open after openChange");
      var pressed = role(overlay("menu"), "menuitem", "Profile"), focus, op = __nn.formOp;
      __nn.formOp = function (name, id) { if (name === "focus") focus = id; return op ? op.apply(this, arguments) : ""; };
      dispatch(pressed, "onPointerDown", { pointerType: "touch", buttons: 1 });
      __nn.formOp = op;
      nn.check(pressed.props.tabIndex === -1 && focus === pressed.id, "pressed menu item takes focus without adding a Tab stop");
      nn.tap(role(overlay("menu"), "menuitem", "Profile"));
      nn.check(log() === "log:item" && overlay("menu").props.open === false, "item onClick ran and the menu closed: " + log());
      var sw = nn.find(-1, function (n) { return n.props.role === "switch"; });
      nn.check(sw.props["data-unchecked"] === "" && sw.props["aria-checked"] === false, "switch unchecked");
      nn.tap(nn.byText(-1, "Open menu"));
      nn.tap(role(overlay("menu"), "menuitemcheckbox", "Notify"));
      nn.check(role(overlay("menu"), "menuitemcheckbox", "Notify").props.checked === true && overlay("menu").props.open,
        "checkbox item checked, keeps the menu open");
      sw = nn.find(-1, function (n) { return n.props.role === "switch"; });
      nn.check(sw.props["data-checked"] === "" && nn.find(sw.id, function (n) { return n.props["data-checked"] === ""; }), "switch (same state) checked, thumb too");
    },
  },
  {
    name: "switch: a tap toggles it",
    run: function () {
      nn.tap(nn.find(-1, function (n) { return n.props.role === "switch"; }));
      var sw = nn.find(-1, function (n) { return n.props.role === "switch"; });
      nn.check(sw.props["data-unchecked"] === "" && !role(overlay("menu"), "menuitemcheckbox").props.checked, "unchecked again, the menu's checkbox follows");
    },
  },
  {
    name: "filterable select: empty, matching label, choose, clear after closing",
    run: function () {
      var trigger = nn.find(-1, function (n) { return n.props.className === "cities"; });
      nn.tap(trigger);
      var cities = function () { return overlays().find(function (o) { return o.props.for === trigger.props.$nnTrigger; }); };
      var input = nn.find(cities().id, function (n) { return n.props.placeholder === "Filter cities"; });
      function edit(query) {
        __test.setValue(input.id, query);
        dispatch(input, "onChange");
      }
      edit("zz");
      nn.check(nn.text(cities()).includes("No matches") && !role(cities(), "option"), "no matches");
      edit("li.s");
      nn.check(nn.text(cities()).includes("No matches") && !role(cities(), "option"), "li.s must not match Lisbon");
      edit("");
      nn.check(log() === 'log:["","input-clear",null]', "manual clear: " + log());
      edit(" LIS ");
      nn.check(!nn.text(cities()).includes("No matches") && !role(cities(), "option", "Porto"), "only Lisbon matches");
      nn.tap(role(cities(), "option", "Lisbon"));
      nn.check(log() === 'log:[" LIS ","input-change",null]' && !role(cities(), "option", "Porto"), "retain query during exit");
      dispatch(cities(), "onClosed");
      nn.check(log() === 'log:["","popup-close",null]', "reset after close: " + log());
      nn.check(nn.text(nn.tree(trigger.id)) === "Lisbon" && role(cities(), "option", "Porto"), "selection survives clearing query");
    },
  },
  {
    name: "multiple select: a filtered item press clears the query and keeps the popup open",
    run: function () {
      var trigger = nn.find(-1, function (n) { return n.props.className === "multi-cities"; });
      nn.tap(trigger);
      var cities = function () { return overlays().find(function (o) { return o.props.for === trigger.props.$nnTrigger; }); };
      var input = nn.find(cities().id, function (n) { return n.props.placeholder === "Filter cities"; });
      __test.setValue(input.id, "lis");
      dispatch(input, "onChange");
      nn.check(!role(cities(), "option", "Porto"), "filtered before press");
      nn.tap(role(cities(), "option", "Lisbon"));
      nn.check(log() === 'log:["","input-clear",true]', "multiple item clear: " + log());
      nn.check(cities().props.open && role(cities(), "option", "Porto") && role(cities(), "option", "Lisbon").props.checked,
        "all options reappear with Lisbon checked");
      dispatch(cities(), "onDismiss");
      dispatch(cities(), "onClosed");
      nn.check(log() === 'log:["","input-clear",true]', "no second reset on close");
    },
  },
  {
    name: "select: choosing an item updates the value",
    run: function () {
      var select = overlay("select");
      var apple = role(select, "option", "Apple");
      nn.check(apple.props.checked === false && role(select, "option", "Banana").props.checked === true, "Banana is checked");
      nn.tap(nn.find(-1, function (n) { return n.props.$nnTrigger === select.props.for; }));
      nn.check(role(select, "option", "Banana").props["data-highlighted"] === "" &&
        role(select, "option", "Apple").props["data-highlighted"] === undefined, "only Banana is highlighted on open");
      nn.tap(apple);
      nn.check(nn.text(-1).indexOf("Apple") >= 0 && role(overlay("select"), "option", "Apple").props.checked === true, "Value shows Apple");
      nn.check(nn.find(-1, function (n) { return n.tag === "input" && n.props.name === "fruit" && n.props.value === "a"; }), "hidden input a");
    },
  },
  {
    name: "tabs: data-active and panels",
    run: function () {
      nn.check(nn.text(-1).indexOf("Panel one") >= 0 && nn.text(-1).indexOf("Panel two") < 0, "first panel only");
      nn.tap(nn.byText(-1, "Two"));
      var two = nn.byText(-1, "Two");
      nn.check(two.props["data-active"] === "" && two.props["aria-selected"] === true && nn.text(-1).indexOf("Panel two") >= 0, "second tab active");
      // halo-a11y: Base UI ties the panel to its tab (a reader names the panel "Two")
      var panel = nn.find(-1, function (n) { return n.props.role === "tabpanel" && !n.props.hidden; });
      nn.check(two.props.id && panel && panel.props["aria-labelledby"] === two.props.id && two.props["aria-controls"] === panel.props.id,
        "panel labelled by its tab, the tab controls it: " + JSON.stringify(panel && panel.props) + " / " + two.props.id);
    },
  },
  {
    // halo-a11y: Base UI names a menu by its trigger and a group by its label (Chrome: menu "Open menu", group "Account")
    name: "menu: the popup named by its trigger, a group by its label",
    run: function () {
      var menu = overlay("menu");
      var trigger = nn.find(-1, function (n) { return n.props.$nnTrigger === menu.props.for; });
      var popup = nn.find(menu.id, function (n) { return n.props.$nnPart === "popup"; });
      nn.check(trigger.props.id && popup.props["aria-labelledby"] === trigger.props.id && popup.props.role === "menu", "popup aria-labelledby = trigger id: " + JSON.stringify(popup.props) + " / " + trigger.props.id);
      var group = role(menu, "group"), label = nn.find(menu.id, function (n) { return nn.text(n) === "Account"; });
      nn.check(group && label && label.props.id && group.props["aria-labelledby"] === label.props.id, "group aria-labelledby = its label's id: " + JSON.stringify(group && group.props) + " / " + JSON.stringify(label && label.props));
      var notify = role(menu, "menuitemcheckbox", "Notify");
      nn.check(notify && notify.props["aria-checked"] === notify.props.checked && typeof notify.props.checked === "boolean", "a checkbox item's aria-checked follows its state: " + JSON.stringify(notify && notify.props));
    },
  },
  {
    name: "sonner: toast() renders sonner's card in an nn-toaster",
    drain: 1000, // a window: checked before sonner's 4 s auto-dismiss timer
    run: function () {
      nn.check(!nn.find(-1, function (n) { return n.tag === "li" && n.props.$nnToast; }), "no sonner card without toasts");
      // a11y-android-presented-screens: sonner's <section> is there before any toast (Chrome's empty region)
      var empty = nn.find(-1, function (n) { return n.tag === "nn-toaster"; });
      nn.check(empty && empty.props.role === "region" && empty.props["aria-label"] === "Notifications alt+T", "an empty toaster region 'Notifications alt+T': " + JSON.stringify(empty && empty.props));
      nn.tap(nn.byText(-1, "Toast"));
      var toaster = nn.find(-1, function (n) { return n.tag === "nn-toaster"; });
      nn.check(toaster && ["onToastSwipe", "onToastClosed", "onToastInteract", "onToastTap"].every(function (e) { return toaster.props.$events.indexOf(e) >= 0; }),
        "nn-toaster listens to the native toast events");
      var ol = toaster && nn.find(toaster.id, function (n) { return n.tag === "ol"; });
      nn.check(ol && ol.props.$nnToastViewport.edge === "bottom" && ol.props.$nnToastViewport.gap === 14 && ol.props.$nnToastViewport.visible === 3
        && ol.props.style.position === "fixed" && ol.props.style.left === 16 && ol.props.style.bottom === 16, "the viewport: sonner's mobile offsets and stack: " + JSON.stringify(ol && ol.props));
      var li = toaster && nn.find(toaster.id, function (n) { return n.tag === "li"; });
      S.sonnerToaster = toaster && toaster.id;
      S.sonnerId = li && li.props.$nnToast.id;
      nn.check(li && li.props.$nnToast.swipe.join() === "bottom,right" && li.props.$nnToast.ending === false && li.props["data-type"] === "success",
        "a card per toast with its swipe directions: " + JSON.stringify(li && li.props.$nnToast));
      nn.check(li && li.props.className === "cn-toast" && li.props.style.background === "var(--popover)" && li.props.style.padding === 16
        && li.props.style.borderColor === "#ededed", "sonner's look, themed by the Toaster's variables and classNames: " + JSON.stringify(li && li.props.style));
      nn.check(li && nn.text(li).indexOf("Saved") >= 0 && nn.text(li).indexOf("All good") >= 0 && nn.text(li).indexOf("Undo") >= 0, "title, description and action");
      nn.check(li && nn.find(li.id, function (n) { return n.props["data-icon"] === ""; }), "the success icon");
    },
  },
  {
    name: "sonner: a second toast stacks; tap expands; swipe and close remove it",
    drain: 1000, // a window: checked before sonner's 4 s auto-dismiss timer
    run: function () {
      nn.tap(nn.byText(-1, "Toast 2"));
      var cards = [];
      (function walk(n) { if (n.tag === "li") cards.push(n); (n.children || []).forEach(walk); })(nn.tree(S.sonnerToaster));
      nn.check(cards.length === 2 && nn.text(cards[0]).indexOf("Second") >= 0, "newest first");
      var behind = cards[1] && cards[1].children.filter(function (c) { return c.tag; })[0];
      nn.check(behind && behind.props.style.opacity === 0, "the card behind hides its content (collapsed)");
      __nnDispatch(S.sonnerToaster, "onToastTap", JSON.stringify({ id: cards[0].props.$nnToast.id }));
      var ol = nn.find(S.sonnerToaster, function (n) { return n.tag === "ol"; });
      nn.check(ol.props.$nnToastViewport.expanded === true, "a tap on a toast expands the stack");
      __nnDispatch(S.sonnerToaster, "onToastSwipe", JSON.stringify({ id: S.sonnerId, direction: "down" }));
      var swiped = nn.find(S.sonnerToaster, function (n) { return n.tag === "li" && n.props.$nnToast.id === S.sonnerId; });
      nn.check(swiped && swiped.props.$nnToast.ending === "down" && swiped.props["data-swipe-out"] === true, "a swipe ends the toast: " + JSON.stringify(swiped && swiped.props.$nnToast));
      __nnDispatch(S.sonnerToaster, "onToastClosed", JSON.stringify({ id: S.sonnerId }));
      nn.check(!nn.find(S.sonnerToaster, function (n) { return n.tag === "li" && n.props.$nnToast.id === S.sonnerId; }), "toastClosed drops the card");
    },
  },
  {
    name: "Base UI toast: the app's ToastList renders in an nn-toaster",
    run: function () {
      nn.tap(nn.byText(-1, "Base toast"));
      var toasters = [];
      (function walk(n) { if (n.tag === "nn-toaster") toasters.push(n); (n.children || []).forEach(walk); })(nn.tree(-1));
      var toaster = toasters.filter(function (t) { return nn.find(t.id, function (n) { return n.props.$nnToast && nn.text(n).indexOf("Added") >= 0; }); })[0];
      nn.check(!!toaster, "an nn-toaster with the card");
      var viewport = toaster && nn.find(toaster.id, function (n) { return n.props.$nnToastViewport; });
      nn.check(viewport && viewport.props.className === "viewport" && viewport.props.$nnToastViewport.peek === 12 && viewport.props.$nnToastViewport.origin === "edge",
        "the app's viewport element carries the stack: " + JSON.stringify(viewport && viewport.props));
      var card = toaster && nn.find(toaster.id, function (n) { return !!n.props.$nnToast; });
      nn.check(card && card.props.className === "card" && card.props["data-type"] === "success" && card.props.$nnToast.swipe.join() === "down,right",
        "the app's Toast.Root with Base UI's data attributes: " + JSON.stringify(card && card.props));
      nn.check(card && nn.text(card).indexOf("Added") >= 0 && nn.text(card).indexOf("Parka · L") >= 0, "Title and Description render the toast's text");
      S.baseToaster = toaster && toaster.id;
      S.baseId = card && card.props.$nnToast.id;
      nn.tap(nn.byText(card.id, "Dismiss"));
      var ending = nn.find(S.baseToaster, function (n) { return n.props.$nnToast && n.props.$nnToast.id === S.baseId; });
      nn.check(ending && ending.props.$nnToast.ending === true && ending.props["data-ending-style"] === "", "Close ends it (native slides it out)");
      __nnDispatch(S.baseToaster, "onToastClosed", JSON.stringify({ id: S.baseId }));
      nn.check(!nn.find(S.baseToaster, function (n) { return n.props.$nnToast && n.props.$nnToast.id === S.baseId; })
        && nn.text(-1).indexOf("log:removed") >= 0, "toastClosed removes it and calls onRemove");
    },
  },
  {
    name: "Avatar: the fallback without an image",
    run: function () {
      nn.check(nn.text(-1).indexOf("FS") >= 0, "fallback initials");
      // radix-base-shim-gaps: an Image is out of sight and the Fallback shows until native reports the img's load; an
      // error unmounts it and keeps the Fallback (Base UI). MAIN: "loaded" at once: no Fallback, a broken image's alt text.
      function img(alt) { return nn.find(-1, function (n) { return n.tag === "img" && n.props.alt === alt; }); }
      function av() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "av"; })); }
      var ok = img("ok"), bad = img("broken");
      nn.check(ok && bad && ok.props["aria-hidden"] === true && ok.props.style.width === "1px" && ok.props.style.opacity === 0, "loading: out of sight: " + JSON.stringify(ok && ok.props));
      nn.check(nn.text(-1).indexOf("OK") >= 0 && nn.text(-1).indexOf("BR") >= 0, "both fallbacks while loading");
      nn.check(av() === "av: loading", "onLoadingStatusChange loading: " + av());
      __nnDispatch(ok.id, "onLoad", "{}");
      __nnDispatch(bad.id, "onError", "{}");
      ok = img("ok");
      nn.check(ok && ok.props["aria-hidden"] === undefined && !ok.props.style, "loaded: shown: " + JSON.stringify(ok && ok.props));
      nn.check(nn.text(-1).indexOf("OK") < 0 && av() === "av: loading loaded", "loaded: no fallback; " + av());
      nn.check(!img("broken") && nn.text(-1).indexOf("BR") >= 0, "error: no img, the fallback stays");
    },
  },
  {
    name: "nested dialogs: an AlertDialog inside a Dialog draws no backdrop of its own (Base UI: one dialog root context)",
    run: function () {
      nn.tap(nn.byText(-1, "Open outer"));
      var outer = overlays().filter(function (o) { return o.props.kind === "dialog" && o.props.open; })[0];
      nn.check(outer && nn.find(outer.id, function (n) { return n.props.$nnPart === "backdrop"; }), "the outer dialog has its backdrop");
      nn.tap(nn.byText(-1, "Ask"));
      var alert = overlay("alert-dialog");
      nn.check(alert && alert.props.open === true && alert.props.nested, "the alert dialog is open and nested: " + JSON.stringify(alert && alert.props));
      nn.check(alert && !nn.find(alert.id, function (n) { return n.props.$nnPart === "backdrop"; }), "no backdrop for the nested alert dialog");
    },
  },
  {
    // a11y-keyboard-reach: Base UI's ToggleGroup is a composite (one Tab stop: the first enabled item until one takes
    // focus; the arrows / Home / End move focus, skipping disabled items, wrapping; prevented only when focus moves).
    // MAIN: every item tabIndex 0 (4 Tab stops in the Shop's swatches; Chrome 1), keys did nothing.
    name: "ToggleGroup: roving tabindex and arrow keys",
    run: function () {
      function tg(c) { return nn.find(-1, function (n) { return n.props["data-testid"] === "tg-" + c; }); }
      function stops() { return ["red", "blue", "green", "black"].filter(function (c) { return tg(c).props.tabIndex === 0; }).join(); }
      nn.check(stops() === "red" && tg("blue").props.tabIndex === -1, "one Tab stop, the first enabled item: " + stops());
      var r = dispatch(tg("red"), "onKeyDown", { key: "ArrowRight" });
      nn.check((r & 4) && stops() === "blue", "ArrowRight: prevented, the stop moves on (" + r + "): " + stops());
      r = dispatch(tg("blue"), "onKeyDown", { key: "ArrowRight" });
      nn.check((r & 4) && stops() === "black", "ArrowRight skips the disabled item: " + stops());
      dispatch(tg("black"), "onKeyDown", { key: "ArrowRight" });
      nn.check(stops() === "red", "wraps to the first: " + stops());
      dispatch(tg("red"), "onKeyDown", { key: "End" });
      nn.check(stops() === "black", "End: the last enabled: " + stops());
      dispatch(tg("black"), "onKeyDown", { key: "Home" });
      r = dispatch(tg("red"), "onKeyDown", { key: "ArrowDown" });
      nn.check(stops() === "red" && !(r & 4), "Home: the first; ArrowDown in a horizontal group: not used, not prevented (" + r + ")");
      dispatch(tg("blue"), "onFocus", {});
      nn.check(stops() === "blue", "focus on an item makes it the stop: " + stops());
      nn.tap(tg("black"));
      nn.check(tg("black").props["aria-pressed"] === true && tg("blue").props["aria-pressed"] === false, "a tap still presses (single value)");
    },
  },
  {
    // a11y-android-presented-screens: Base UI's Accordion root has no role (MAIN: an extra unnamed region); a panel is a
    // region named by its trigger (aria-labelledby, Base UI's), as Chrome reads the real Base UI
    name: "Accordion: no root region, panels labelled by their triggers",
    run: function () {
      var trigger = nn.byText(-1, "Shipping");
      nn.tap(trigger);
      trigger = nn.byText(-1, "Shipping");
      var panel = nn.find(-1, function (n) { return n.props.role === "region" && nn.text(n) === "Ships in 2 days"; });
      nn.check(panel && trigger.props.id && panel.props["aria-labelledby"] === trigger.props.id, "panel labelled by its trigger: " + JSON.stringify(panel && panel.props) + " / " + trigger.props.id);
      var root = nn.find(-1, function (n) { return n.props["data-testid"] === "acc"; });
      nn.check(root && root.props.role === undefined, "no role on the root: " + (root && root.props.role));
    },
  },
];
