// The Radix UI shims (src/runtime/shims/radix) in JavaScriptCore, driven the way native drives them: taps (onClick),
// the nn-overlay's native events (onDismiss, onClosed, onOpenChange).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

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
  return nn.find(typeof root === "number" ? root : root.id, function (n) { return n.props.role === r && (!label || nn.text(n).indexOf(label) >= 0); });
}
function byRole(r, label) { return nn.find(-1, function (n) { return n.props.role === r && (!label || nn.text(n).indexOf(label) >= 0); }); }
function part(root, p) { return nn.find(root.id, function (n) { return n.props.$nnPart === p; }); }

globalThis.__scenario = [
  {
    name: "mount: menus, selects and tooltips keep their parts mounted, dialogs do not",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(!overlay("dialog"), "a closed dialog renders no nn-overlay");
      var menu = overlay("menu");
      nn.check(menu && menu.props.open === false && menu.props.for, "menu nn-overlay mounted closed: " + JSON.stringify(menu && menu.props));
      var trigger = nn.find(-1, function (n) { return n.props.$nnTrigger === menu.props.for; });
      nn.check(trigger && nn.text(trigger) === "Open menu" && trigger.props["data-state"] === "closed" && trigger.props["aria-haspopup"] === "menu", "menu trigger: " + JSON.stringify(trigger && trigger.props));
      nn.check(role(menu, "menuitem", "Profile") && role(menu, "menuitemcheckbox", "Notify") && role(menu, "separator") && nn.find(menu.id, function (n) { return nn.text(n) === "Account"; }), "menu roles and labels");
      nn.check(role(menu, "menuitemradio", "Medium").props.checked === true && role(menu, "menuitemradio", "Small").props.checked === false, "radio items");
      var pos = part(menu, "positioner");
      nn.check(pos && pos.props.sideOffset === 4 && pos.props.align === "end" && pos.props.side === "bottom", "positioner: " + JSON.stringify(pos && pos.props));
      var popup = part(menu, "popup");
      nn.check(popup.props["data-side"] === "bottom" && popup.props["data-align"] === "end" && popup.props["data-state"] === "closed" && popup.props.style["--radix-dropdown-menu-content-transform-origin"] === "var(--transform-origin)",
        "popup: Radix attributes and CSS variables: " + JSON.stringify(popup.props));
      nn.check(popup.props["data-open"] === undefined && popup.props["data-closed"] === undefined, "no Base UI attributes");
      var sub = overlays().filter(function (o) { return o.props.kind === "menu" && o.props.nested; })[0];
      var subTrigger = role(menu, "menuitem", "More");
      nn.check(sub && subTrigger && subTrigger.props.$nnTrigger === sub.props.for && nn.find(menu.id, function (n) { return n.id === sub.id; }), "submenu: its own nn-overlay inside the menu's, tied to its trigger");
      nn.check(!pos.props.style?.zIndex && part(sub, "positioner").props.style?.zIndex > 50, "only nested popups clear a z-50 parent");
      var select = overlay("select");
      nn.check(select && nn.text(-1).indexOf("Pick a fruit") >= 0, "Select.Value shows the placeholder");
      var st = nn.find(-1, function (n) { return n.props.role === "combobox"; });
      nn.check(st.props["data-placeholder"] === "" && st.props["data-state"] === "closed", "select trigger: data-placeholder");
      nn.check(nn.find(-1, function (n) { return n.tag === "input" && n.props.type === "hidden" && n.props.name === "fruit" && n.props.value === ""; }), "the select's hidden input (empty)");
      // Radix's Popper defaults collisionPadding to 0, its Select content to CONTENT_MARGIN 10 (both positions); the
      // native placement's own default (no attribute) is Base UI's 5 (ipad-corpus-images skeptic)
      nn.check(pos.props.collisionPadding === 0, "menu positioner: collisionPadding 0: " + JSON.stringify(pos.props));
      nn.check(part(select, "positioner").props.collisionPadding === 10, "select positioner: collisionPadding 10: " + JSON.stringify(part(select, "positioner").props));
      var tip = overlay("tooltip");
      nn.check(tip && tip.props.open === false && part(tip, "popup").props["data-state"] === "closed" && part(tip, "popup").props.role === "tooltip", "tooltip kept mounted, closed");
      nn.check(part(tip, "positioner").props.side === "top" && part(tip, "arrow"), "tooltip: side top, arrow part");
    },
  },
  {
    name: "dialog: asChild trigger opens it; data-state; onOpenChange(open) only; a native dismissal closes; closed unmounts",
    run: function () {
      var a = nn.byText(-1, "Open dialog");
      nn.check(a.tag === "a" && a.props.className === "t" && a.props.$nnTrigger, "asChild: the child element is the trigger: " + JSON.stringify(a));
      nn.tap(a);
      var d = overlay("dialog");
      nn.check(d && d.props.open === true && log() === "log:dialog true undefined", "open; onOpenChange(true) with no second argument: " + log());
      var popup = part(d, "popup");
      nn.check(!popup.props.$nnInitialFocus, "the direct trigger keeps popup focus");
      nn.check(popup.props["data-state"] === "open" && popup.props["data-side"] === "right" && popup.props.role === "dialog" && part(d, "backdrop").props["data-state"] === "open",
        "content and overlay: data-state open; the Sheet's data-side passes through");
      nn.check(nn.byText(-1, "Open dialog").props["data-state"] === "open" && nn.byText(-1, "Open dialog").props["aria-expanded"] === true, "trigger data-state open");
      dispatch(d, "onDismiss", { reason: "outside-press" });
      nn.check(overlay("dialog").props.open === false && log() === "log:dialog false undefined", "an outside tap closes it: " + log());
      nn.check(part(overlay("dialog"), "popup").props["data-state"] === "closed", "closing: data-state closed while native animates");
      dispatch(overlay("dialog"), "onClosed");
      nn.check(!overlay("dialog"), "unmounted once native reports closed");
    },
  },
  {
    name: "dialog: onPointerDownOutside's preventDefault keeps it open; Close closes it",
    run: function () {
      nn.tap(nn.byText(-1, "Keep open"));
      nn.tap(nn.byText(-1, "Open dialog"));
      var r = dispatch(overlay("dialog"), "onDismiss", { reason: "outside-press" });
      nn.check(overlay("dialog").props.open === true && (r & 4), "still open, the dismissal reported prevented (" + r + ")");
      dispatch(overlay("dialog"), "onDismiss", { reason: "swipe" });
      nn.check(overlay("dialog").props.open === false, "a swipe is not an outside interaction: closes");
      dispatch(overlay("dialog"), "onClosed");
      nn.tap(nn.byText(-1, "Open dialog"));
      nn.tap(nn.byText(overlay("dialog").id, "Close"));
      nn.check(overlay("dialog").props.open === false, "Close");
      dispatch(overlay("dialog"), "onClosed");
    },
  },
  {
    name: "dialog: a trigger handler's preventDefault() keeps it closed; a Content without a Portal makes its own nn-overlay",
    run: function () {
      nn.check(!nn.find(-1, function (n) { return n.props.className === "page-ov"; }), "an Overlay outside its Portal: nothing in the page while closed (Radix's Presence)");
      nn.tap(nn.byText(-1, "Blocked"));
      nn.check(!overlay("dialog"), "not opened");
    },
  },
  {
    name: "opening a dialog from a menu selects the first input",
    run: function () {
      nn.tap(nn.byText(-1, "Open menu"));
      nn.tap(role(overlay("menu"), "menuitem", "Rename"));
      nn.check(part(overlay("dialog"), "popup").props.$nnInitialFocus === "select", "Rename should select the title");
      dispatch(overlay("dialog"), "onDismiss");
      dispatch(overlay("dialog"), "onClosed");
    },
  },
  {
    name: "menu: an item's onSelect runs and the menu closes; preventDefault keeps it open; checkbox and radio items",
    run: function () {
      nn.tap(nn.byText(-1, "Open menu"));
      nn.check(overlay("menu").props.open === true && part(overlay("menu"), "popup").props["data-state"] === "open", "open after openChange");
      nn.tap(role(overlay("menu"), "menuitem", "Profile"));
      nn.check(log() === "log:item" && overlay("menu").props.open === false, "onSelect ran, the menu closed: " + log());
      dispatch(overlay("menu"), "onOpenChange", { open: true, reason: "trigger-press" });
      nn.tap(role(overlay("menu"), "menuitem", "Stay"));
      nn.check(log() === "log:kept" && overlay("menu").props.open === true, "onSelect preventDefault: still open");
      nn.tap(role(overlay("menu"), "menuitemcheckbox", "Notify"));
      var cb = role(overlay("menu"), "menuitemcheckbox", "Notify");
      nn.check(cb.props.checked === true && cb.props["data-state"] === "checked" && nn.text(cb).indexOf("✓") >= 0, "checkbox item checked, its indicator shows");
      dispatch(overlay("menu"), "onOpenChange", { open: true, reason: "trigger-press" });
      nn.tap(role(overlay("menu"), "menuitemradio", "Small"));
      nn.check(role(overlay("menu"), "menuitemradio", "Small").props.checked === true && role(overlay("menu"), "menuitemradio", "Medium").props.checked === false, "radio item chosen");
    },
  },
  {
    name: "menu: a submenu item closes the submenu and its parent",
    run: function () {
      dispatch(overlay("menu"), "onOpenChange", { open: true, reason: "trigger-press" });
      var sub = overlays().filter(function (o) { return o.props.nested; })[0];
      dispatch(sub, "onOpenChange", { open: true, reason: "trigger-press" });
      nn.tap(role(sub, "menuitem", "Deep"));
      sub = overlays().filter(function (o) { return o.props.nested; })[0];
      nn.check(log() === "log:deep" && sub.props.open === false && overlay("menu").props.open === false, "both closed: " + log());
    },
  },
  {
    name: "select: choosing an item shows its ItemText, checks it and fills the hidden input",
    run: function () {
      var select = overlay("select");
      nn.check(role(select, "option", "Apple").props.checked === false, "nothing chosen");
      nn.tap(role(select, "option", "Apple"));
      var st = nn.find(-1, function (n) { return n.props.role === "combobox"; });
      nn.check(nn.text(st).indexOf("Apple") >= 0 && st.props["data-placeholder"] === undefined && log() === "log:select apple", "Value shows Apple: " + nn.text(st) + " " + log());
      var apple = role(overlay("select"), "option", "Apple");
      nn.check(apple.props.checked === true && apple.props["data-state"] === "checked" && nn.text(apple).indexOf("✓") >= 0, "item checked, indicator shown");
      nn.check(nn.find(-1, function (n) { return n.tag === "input" && n.props.name === "fruit" && n.props.value === "apple"; }), "hidden input apple");
      var focused, op = __nn.formOp;
      __nn.formOp = function (name, id) { if (name === "focus") focused = id; return op ? op.apply(this, arguments) : ""; };
      try { nn.tap(st); } finally { __nn.formOp = op; }
      nn.check(focused === apple.id, "reopening the Select focuses its checked option");
      dispatch(overlay("select"), "onDismiss");
      nn.check(part(overlay("select"), "popup").props["data-side"] === "bottom", "popper content has data-side");
      nn.check(part(overlay("select"), "popup").props["data-align"] === "start" && part(overlay("select"), "positioner").props.align === "start", "popper content: Radix's default align start");
    },
  },
  {
    name: "checkbox: indeterminate → checked → unchecked; switch, radio group, toggle group",
    run: function () {
      var cb = byRole("checkbox");
      nn.check(cb.props["aria-checked"] === "mixed" && cb.props["data-state"] === "indeterminate" && nn.text(cb) === "✓", "indeterminate shows its indicator");
      nn.tap(cb);
      cb = byRole("checkbox");
      nn.check(cb.props["data-state"] === "checked" && nn.find(-1, function (n) { return n.tag === "input" && n.props.name === "agree" && n.props.value === "on"; }), "checked, hidden input on");
      nn.tap(cb);
      cb = byRole("checkbox");
      nn.check(cb.props["data-state"] === "unchecked" && nn.text(cb) === "" && !nn.find(-1, function (n) { return n.tag === "input" && n.props.name === "agree"; }), "unchecked: no indicator, no input");
      var sw = byRole("switch");
      nn.check(sw.props["data-state"] === "checked" && sw.props["aria-checked"] === true && nn.find(sw.id, function (n) { return n.props["data-state"] === "checked" && n.id !== sw.id; }), "switch defaultChecked, thumb too");
      nn.tap(sw);
      nn.check(byRole("switch").props["data-state"] === "unchecked", "switch toggled");
      nn.check(byRole("radio", "A").props["data-state"] === "checked" && byRole("radio", "B").props["data-state"] === "unchecked", "radio a");
      nn.tap(byRole("radio", "B"));
      nn.check(byRole("radio", "B").props["data-state"] === "checked" && nn.find(-1, function (n) { return n.tag === "input" && n.props.name === "plan" && n.props.value === "b"; }), "radio b, hidden input b");
      nn.check(byRole("radiogroup") && nn.byText(-1, "Left").props["data-state"] === "on" && nn.byText(-1, "Left").props.role === "radio", "toggle group single: Left on");
      nn.tap(nn.byText(-1, "Right"));
      nn.check(nn.byText(-1, "Right").props["data-state"] === "on" && nn.byText(-1, "Left").props["data-state"] === "off", "Right on");
    },
  },
  {
    name: "tabs and accordion (through the radix-ui umbrella): data-state, panels",
    run: function () {
      nn.check(nn.text(-1).indexOf("Panel one") >= 0 && nn.text(-1).indexOf("Panel two") < 0, "first panel only");
      // forceMount: the closed panels stay mounted and shown (Radix's Presence), only data-state says closed / inactive
      var t3 = nn.find(-1, function (n) { return n.props.role === "tabpanel" && nn.text(n) === "Panel three"; });
      var a3 = nn.find(-1, function (n) { return n.props.role === "region" && nn.text(n) === "Answer three"; });
      nn.check(t3 && t3.props["data-state"] === "inactive" && !t3.props.hidden, "forceMount tab panel: inactive, not hidden: " + JSON.stringify(t3 && t3.props));
      nn.check(a3 && a3.props["data-state"] === "closed" && !a3.props.hidden, "forceMount accordion panel: closed, not hidden: " + JSON.stringify(a3 && a3.props));
      nn.check(nn.byText(-1, "One").props["data-state"] === "active" && nn.byText(-1, "Two").props["data-state"] === "inactive", "tab data-state");
      nn.tap(nn.byText(-1, "Two"));
      nn.check(nn.byText(-1, "Two").props["data-state"] === "active" && nn.text(-1).indexOf("Panel two") >= 0 && nn.text(-1).indexOf("Panel one") < 0, "second tab active");
      var a1 = nn.find(-1, function (n) { return n.props.role === "region" && nn.text(n) === "Answer one"; });
      nn.check(a1 && a1.props["data-state"] === "open" && a1.props.style["--radix-accordion-content-height"] === "calc-size(auto, size)" && a1.props.style.animationName === "none",
        "open panel: Radix's height variable is its own size; no mount animation for an initially open one: " + JSON.stringify(a1 && a1.props.style));
      nn.check(nn.byText(-1, "Q1").props["aria-expanded"] === true && nn.byText(-1, "Q1").props["data-state"] === "open", "trigger open");
      nn.tap(nn.byText(-1, "Q2"));
      nn.check(nn.byText(-1, "Q2").props["data-state"] === "open" && nn.byText(-1, "Q1").props["data-state"] === "closed", "single: Q2 opens, Q1 closes");
      var closing = nn.find(-1, function (n) { return n.props.role === "region" && nn.text(n) === "Answer one"; });
      nn.check(closing && closing.props["data-state"] === "closed" && (closing.props.$events || []).indexOf("onAnimationsEnd") >= 0, "Q1's panel stays while its exit runs");
      dispatch(closing, "onAnimationsEnd");
      nn.check(nn.text(-1).indexOf("Answer one") < 0, "gone after its exit animation");
      nn.tap(nn.byText(-1, "Q2"));
      nn.check(nn.byText(-1, "Q2").props["data-state"] === "closed", "collapsible: Q2 closes");
    },
  },
  {
    name: "tooltip: a tap stays the trigger's own; native's openChange opens it",
    run: function () {
      var tip = overlay("tooltip");
      nn.tap(nn.byText(-1, "Hover me"));
      nn.check(log() === "log:tip trigger" && overlay("tooltip").props.open === false, "tap: the button's onClick, tooltip closed");
      dispatch(tip, "onOpenChange", { open: true, reason: "trigger-press" });
      nn.check(overlay("tooltip").props.open === true && part(overlay("tooltip"), "popup").props["data-state"] === "delayed-open", "long-press: delayed-open");
    },
  },
  {
    // native-system-menus-callouts: the Base UI PreviewCard shim's model (a popover, so `native-system` is a system
    // sheet / popover as Base's); MAIN: a tooltip, which no touch opens under `auto` and `native-system` made a callout
    name: "hover card: a popover; a tap follows the link, a long-press starts",
    run: function () {
      var t = nn.find(-1, function (n) { return n.props.className === "card-trigger"; });
      var o = overlays().filter(function (x) { return x.props.for === t.props.$nnTrigger; })[0];
      nn.check(t.tag === "a" && t.props.href === "/u/next" && t.props["data-state"] === "closed", "HoverCard.Trigger asChild: the <a>: " + JSON.stringify(t.props));
      nn.check(!o, "closed: no nn-overlay (a popover's Portal renders while open)" + JSON.stringify(o && o.props));
      nn.tap(t);
      nn.check(log() !== "log:card true", "a tap opens no card: " + log());
      dispatch(t, "onPointerDown", { pointerType: "touch", buttons: 1 });
    },
  },
  {
    name: "hover card: open after the long-press, anchored as a popover; the tap that ends it is not the link's",
    run: function () {
      var t = nn.find(-1, function (n) { return n.props.className === "card-trigger"; });
      var o = overlays().filter(function (x) { return x.props.for === t.props.$nnTrigger; })[0];
      nn.check(o && o.props.kind === "popover" && o.props.open === true && log() === "log:card true", "open as a popover: " + JSON.stringify(o && o.props) + " " + log());
      nn.check(t.props["data-state"] === "open" && part(o, "popup").props.role === "dialog" && part(o, "positioner").props.side === "bottom", "Radix attributes");
      dispatch(t, "onPointerUp", { pointerType: "touch" });
      nn.check(dispatch(t, "onClick", {}) & 4, "the click after the long-press is prevented (no navigation)");
      dispatch(o, "onDismiss", { reason: "outside-press" });
      nn.check(log() === "log:card false", "a tap outside closes: " + log());
      dispatch(o, "onClosed");
      nn.check(!overlays().filter(function (x) { return x.props.for === t.props.$nnTrigger; })[0], "unmounted once closed");
    },
  },
  {
    name: "scroll area: scrolls along the axes with a Scrollbar; slider: native drags it",
    run: function () {
      var vp = nn.find(-1, function (n) { return n.props.className === "vp"; });
      nn.check(vp.props.style.overflowY === "auto" && vp.props.style.overflowX === "hidden", "vertical only: " + JSON.stringify(vp.props.style));
      // the implicit content wrapper: Radix's table width as a block (the runtimes drop a table's block children)
      var wrap = (vp.children || []).filter(function (n) { return n.tag && n.tag !== "#text"; })[0];
      nn.check(wrap && wrap.props.style.minWidth === "100%" && wrap.props.style.width === "fit-content" && !wrap.props.style.display, "wrapper: " + JSON.stringify(wrap && wrap.props));
      // Radix 1.4: disableImplicitContentElement renders the children as they are; ScrollArea.Content is the wrapper
      var vp2 = nn.find(-1, function (n) { return n.props.className === "vp2"; });
      var kids = (vp2.children || []).filter(function (n) { return n.tag && n.tag !== "#text"; });
      var sc = kids.length === 1 && kids[0];
      nn.check(vp2.props.style.overflowX === "auto" && vp2.props.style.overflowY === "hidden" && !("disableImplicitContentElement" in vp2.props), "vp2: " + JSON.stringify(vp2.props));
      nn.check(sc && sc.props.className === "sc" && sc.props.style.minWidth === "100%" && sc.props.style.width === "fit-content" && sc.props.style.padding === 4,
        "the Content is the viewport's only child: " + JSON.stringify(sc && sc.props));
      var slider = nn.find(-1, function (n) { return n.props.$nnSlider; });
      nn.check(slider.props.$nnSlider.values[0] === 30 && slider.props.$nnSlider.thumbAlignment === "edge", "slider values: " + JSON.stringify(slider.props.$nnSlider));
      nn.check(part(slider, "slider-thumb").props["aria-valuenow"] === 30 && part(slider, "slider-indicator") && part(slider, "slider-track"), "thumb, range, track parts");
      nn.check(part(slider, "slider-indicator").props.$nnOrigin === 0, "zero origin survives a negative minimum");
      const pair = nn.find(-1, n => n.props["data-testid"] === "range");
      nn.check(part(pair, "slider-indicator").props.$nnOrigin === undefined, "a two-thumb range ignores origin");
      dispatch(slider, "onValueChange", { value: [55], index: 0 });
      dispatch(slider, "onValueCommitted", { value: [55] });
      slider = nn.find(-1, function (n) { return n.props.$nnSlider; });
      nn.check(slider.props.$nnSlider.values[0] === 55 && log() === "log:slider 55", "dragged to 55: " + log());
      // radix-base-shim-gaps: Radix names the thumbs from their index (getLabel); MAIN: none (VoiceOver / TalkBack read no name)
      function thumbs(id) {
        var root = nn.find(-1, function (n) { return n.props["data-testid"] === id; }), out = [];
        (function walk(n) { if (n.props && n.props.$nnPart === "slider-thumb") out.push(n); (n.children || []).forEach(walk); })(root);
        return out.map(function (t) { return t.props["aria-label"] + "=" + t.props["aria-valuenow"]; }).join();
      }
      nn.check(thumbs("range") === "Minimum=20,Top=80", "range thumbs: Minimum, the app's label wins: " + thumbs("range"));
      nn.check(thumbs("triple") === "Value 1 of 3=10,Value 2 of 3=50,Value 3 of 3=90", "three thumbs: " + thumbs("triple"));
      nn.check(part(slider, "slider-thumb").props["aria-label"] === undefined, "a single thumb has no label");
    },
  },
  {
    name: "popover (umbrella): trigger opens it, anchored content with data-side",
    run: function () {
      nn.tap(nn.byText(-1, "Open popover"));
      var p = overlay("popover");
      nn.check(p && p.props.open === true && p.props.modal === false && part(p, "popup").props["data-side"] === "top", "popover open, non-modal, side top");
      // corpus-depth: Radix Popper's own variables (shadcn-v4's mobile nav: w-(--radix-popper-available-width))
      var ps = p && part(p, "popup").props.style;
      nn.check(ps && ps["--radix-popper-available-width"] === "var(--available-width)" && ps["--radix-popper-available-height"] === "var(--available-height)" &&
        ps["--radix-popper-anchor-width"] === "var(--anchor-width)" && ps["--radix-popper-transform-origin"] === "var(--transform-origin)",
        "popper variables: " + JSON.stringify(ps));
    },
  },
];
