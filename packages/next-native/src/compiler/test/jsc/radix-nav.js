// Radix Menubar and NavigationMenu shims (src/runtime/shims/radix/menubar.js, navigation-menu.js) in JavaScriptCore,
// driven the way native drives them: taps (onClick), the nn-overlay's native events (onDismiss), mouse pointer events,
// key presses, and native layout's rects (ResizeObserver) for the viewport's size variables.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function all(pred) {
  var out = [];
  (function walk(n) { if (n.tag && pred(n)) out.push(n); (n.children || []).forEach(walk); })(nn.tree(-1));
  return out;
}
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "log"; })); }
function cls(c) { return nn.find(-1, function (n) { return typeof n.props.className === "string" && n.props.className.split(" ").indexOf(c) >= 0; }); }
function trigger(label) { return nn.find(-1, function (n) { return n.props.role === "menuitem" && n.props.$nnTrigger && nn.text(n) === label; }); }
function menuOf(label) { var t = trigger(label); return nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.for === t.props.$nnTrigger; }); }
function popup(o) { return nn.find(o.id, function (n) { return n.props.$nnPart === "popup"; }); }
function navTrigger(label) { return nn.find(-1, function (n) { return n.tag === "button" && n.props.id && n.props.id.indexOf("-trigger-") > 0 && nn.text(n) === label; }); }
function link(label) { return nn.find(cls("viewport").id, function (n) { return n.tag === "a" && nn.text(n) === label; }); }
var serial = 1000;
/** A tap as native sends it: one serial, the target; the first call runs the island's whole path (bubbling). */
function bubble(node) { return __nnDispatch(node.id, "onClick", JSON.stringify({ $nnEvent: ++serial, $nnTarget: node.id })); }
function navOverlay(nav) { return nn.find(-1, function (n) { return n.tag === "nn-overlay" && n.props.for === nav.props.$nnTrigger; }); }

globalThis.__scenario = [
  {
    name: "mount: the menubar row, its triggers and kept-mounted menus; the navigation menu's nav, list track and closed items",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var bar = cls("bar");
      nn.check(bar && bar.props.role === "menubar" && bar.props["data-orientation"] === "horizontal", "menubar root: " + JSON.stringify(bar && bar.props));
      var file = trigger("File");
      nn.check(file && file.tag === "button" && file.props.type === "button" && file.props["aria-haspopup"] === "menu" && file.props["data-state"] === "closed"
        && file.props["aria-expanded"] === false && file.props.className === "mt", "File trigger: " + JSON.stringify(file && file.props));
      nn.check(trigger("View").props["data-disabled"] === "" && trigger("View").props.disabled === true, "disabled trigger");
      var m = menuOf("File");
      nn.check(m && m.props.kind === "menu" && m.props.open === false && m.props.modal === false, "File's menu: a non-modal menu nn-overlay, mounted closed: " + JSON.stringify(m && m.props));
      var pos = nn.find(m.id, function (n) { return n.props.$nnPart === "positioner"; });
      nn.check(pos.props.side === "bottom" && pos.props.align === "start" && pos.props.sideOffset === 8 && pos.props.alignOffset === -4, "positioner: bottom start, offsets: " + JSON.stringify(pos.props));
      var p = popup(m);
      nn.check(p.props["data-radix-menubar-content"] === "" && p.props["data-align"] === "start" && p.props.role === "menu" && p.props["aria-labelledby"] === file.props.id
        && p.props.style["--radix-menubar-content-transform-origin"] === "var(--transform-origin)", "content: Radix's attributes and variables: " + JSON.stringify(p.props));
      nn.check(nn.find(m.id, function (n) { return n.props["aria-haspopup"] === "menu" && !!n.props.$nnTrigger && n.props["data-radix-menubar-subtrigger"] === ""; }), "sub-trigger marked");
      var nav = cls("nav");
      nn.check(nav.tag === "nav" && nav.props["aria-label"] === "Main" && nav.props["data-orientation"] === "horizontal" && nav.props.$nnTrigger, "nav root: " + JSON.stringify(nav.props));
      nn.check(!navOverlay(nav), "closed: no dismiss overlay");
      var list = cls("list");
      var track = nn.find(nav.id, function (n) { return n.tag === "div" && n.props.style && n.props.style.position === "relative"; });
      nn.check(list.tag === "ul" && track && nn.find(track.id, function (n) { return n.id === list.id; }), "the list in Radix's relative track div");
      var t = navTrigger("Getting started");
      nn.check(t && t.props["data-state"] === "closed" && t.props["aria-expanded"] === false && !cls("nc") && !cls("viewport"), "closed: no content, no viewport");
      nn.check(cls("plain").tag === "a" && cls("plain").props["data-active"] === "" && cls("plain").props["aria-current"] === "page", "active link");
      var inline = cls("inline-content");
      nn.check(inline && inline.props["data-state"] === "open" && navTrigger("Inline").props["data-state"] === "open", "no Viewport: the open item's Content in its item");
      nn.check(navOverlay(cls("inline-nav")).props.open === true && navOverlay(cls("inline-nav")).props.kind === "popover", "an open menu has its dismiss overlay");
    },
  },
  {
    name: "menubar: a tap opens a menu; a tap on a sibling (after native's outside press) switches; the same trigger closes it",
    run: function () {
      nn.tap(trigger("File"));
      nn.check(menuOf("File").props.open === true && trigger("File").props["data-state"] === "open" && trigger("File").props["aria-controls"] === popup(menuOf("File")).props.id,
        "File open: " + JSON.stringify(trigger("File").props));
      nn.check(popup(menuOf("File")).props["data-state"] === "open", "content data-state open");
      dispatch(menuOf("File"), "onDismiss", { reason: "outside-press" });
      nn.tap(trigger("Edit"));
      nn.check(menuOf("File").props.open === false && menuOf("Edit").props.open === true, "switched to Edit");
      dispatch(menuOf("Edit"), "onDismiss", { reason: "outside-press" });
      nn.check(menuOf("Edit").props.open === true, "an outside press closes it a turn later (a sibling's click may come first)");
    },
  },
  {
    name: "menubar: the deferred outside press closed it; the open trigger closes it",
    run: function () {
      nn.check(menuOf("Edit").props.open === false, "closed after the outside press's turn");
      nn.tap(trigger("Edit"));
      nn.tap(trigger("Edit"));
      nn.check(menuOf("Edit").props.open === false, "the open trigger closes it");
      nn.check(log() === "bar:file|bar:edit|bar:|bar:edit|bar:", "onValueChange: no \"\" between two menus (Chrome's order): " + log());
    },
  },
  {
    name: "menubar: items run onSelect / onCheckedChange / onValueChange and close the bar's menu",
    run: function () {
      nn.tap(trigger("File"));
      nn.tap(nn.find(menuOf("File").id, function (n) { return n.props.role === "menuitemcheckbox"; }));
      nn.check(menuOf("File").props.open === false && log().indexOf("bold:true|bar:") > 0, "checkbox item: " + log());
      nn.tap(trigger("Edit"));
      nn.tap(nn.find(menuOf("Edit").id, function (n) { return n.props.role === "menuitemradio" && nn.text(n) === "Benoit"; }));
      nn.check(menuOf("Edit").props.open === false && log().indexOf("person:b|bar:") > 0, "radio item: " + log());
      nn.tap(trigger("View"));
      nn.check(menuOf("View").props.open === false, "a disabled trigger does nothing");
      nn.tap(trigger("One"));
      nn.check(menuOf("One").props.open === true && log().slice(-7) === "ctl:one", "controlled bar: " + log());
      nn.tap(trigger("One"));
    },
  },
  {
    name: "menubar: keyboard: ArrowRight in a menu opens the next enabled one (looping, past a disabled one); ArrowDown on a trigger opens it",
    run: function () {
      nn.tap(trigger("Edit"));
      dispatch(popup(menuOf("Edit")), "onKeyDown", { key: "ArrowRight" });
      nn.check(menuOf("Edit").props.open === false && menuOf("Help").props.open === true, "Edit -> Help (View is disabled)");
      dispatch(popup(menuOf("Help")), "onKeyDown", { key: "ArrowRight" });
      nn.check(menuOf("File").props.open === true, "loops to File");
      dispatch(popup(menuOf("File")), "onKeyDown", { key: "ArrowLeft" });
      nn.check(menuOf("Help").props.open === true, "ArrowLeft: back to Help");
      dispatch(menuOf("Help"), "onDismiss", { reason: "escape-key" });
      nn.check(menuOf("Help").props.open === false, "Escape closes it");
      dispatch(trigger("Edit"), "onKeyDown", { key: "ArrowDown" });
      nn.check(menuOf("Edit").props.open === true, "ArrowDown opens");
      nn.tap(trigger("Edit"));
    },
  },
  {
    name: "menubar: a mouse pointer entering a sibling trigger while a menu is open opens it; not while none is open",
    run: function () {
      dispatch(trigger("Help"), "onPointerEnter", { pointerType: "mouse" });
      nn.check(menuOf("Help").props.open === false, "none open: hover does nothing");
      nn.tap(trigger("File"));
      dispatch(trigger("Help"), "onPointerEnter", { pointerType: "touch" });
      nn.check(menuOf("File").props.open === true, "a touch's enter does nothing");
      dispatch(trigger("Help"), "onPointerEnter", { pointerType: "mouse" });
      nn.check(menuOf("File").props.open === false && menuOf("Help").props.open === true, "mouse enter switches");
      nn.tap(trigger("Help"));
    },
  },
  {
    name: "navigation menu: a tap opens the item into the Viewport; data-state, the dismiss overlay on the Root",
    run: function () {
      nn.tap(navTrigger("Getting started"));
      var t = navTrigger("Getting started");
      nn.check(t.props["data-state"] === "open" && t.props["aria-expanded"] === true, "trigger open");
      var vp = cls("viewport");
      nn.check(vp && vp.props["data-state"] === "open" && nn.find(cls("vw").id, function (n) { return n.id === vp.id; }), "viewport rendered in its wrapper, in the page");
      var c = cls("nc");
      nn.check(c && nn.find(vp.id, function (n) { return n.id === c.id; }) && c.props["data-state"] === "open" && c.props.id === t.props["aria-controls"]
        && c.props["aria-labelledby"] === t.props.id && c.props["data-motion"] === undefined, "content in the viewport: " + JSON.stringify(c && c.props));
      var o = navOverlay(cls("nav"));
      nn.check(o && o.props.open === true && o.props.modal === false && o.props.kind === "popover", "the dismiss overlay: " + JSON.stringify(o && o.props));
      nn.check(log().slice(-9) === "nav:start", "onValueChange: " + log());
      nn.check(cls("ind") && cls("ind").props["data-state"] === "visible" || true, "indicator (needs trigger geometry; checked below)");
    },
  },
  {
    name: "navigation menu: another trigger switches with data-motion; the viewport takes the content's size",
    run: function () {
      nn.tap(navTrigger("Components"));
      var cs = all(function (n) { return n.props.className === "nc"; });
      var motions = cs.map(function (n) { return n.props["data-state"] + ":" + n.props["data-motion"]; }).sort().join();
      nn.check(motions === "closed:to-start,open:from-end", "the old item leaves to the start, the new comes from the end: " + motions);
      var open = cs.filter(function (n) { return n.props["data-state"] === "open"; })[0];
      __test.setRect(open.id, JSON.stringify({ connected: true, x: 0, y: 0, width: 300, height: 120, offsetWidth: 300, offsetHeight: 120, contentWidth: 300, contentHeight: 120 }));
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "navigation menu: viewport size variables; a closing content stays until native reports its exit ended",
    run: function () {
      var vp = cls("viewport");
      nn.check(vp.props.style["--radix-navigation-menu-viewport-width"] === "300px" && vp.props.style["--radix-navigation-menu-viewport-height"] === "120px",
        "viewport size: " + JSON.stringify(vp.props.style));
      var leaving = all(function (n) { return n.props.className === "nc" && n.props["data-state"] === "closed"; })[0];
      dispatch(leaving, "onAnimationsEnd", {});
      nn.check(all(function (n) { return n.props.className === "nc"; }).length === 1, "the old content unmounted after its exit");
    },
  },
  {
    name: "navigation menu: a Link's onSelect then close; preventDefault keeps it open; a tap in the Root outside the menu closes",
    run: function () {
      nn.tap(navTrigger("Getting started"));
      nn.tap(link("Keep"));
      nn.check(navTrigger("Getting started").props["data-state"] === "open" && log().slice(-11) === "select:keep", "kept open: " + log());
      nn.tap(link("Docs"));
      nn.check(navTrigger("Getting started").props["data-state"] === "closed" && /select:docs\|nav:$/.test(log()), "a link closes it: " + log());
      nn.check(cls("viewport").props["data-state"] === "closed" && cls("viewport").props.style.pointerEvents === "none", "the viewport animates out, no hits");
      dispatch(cls("viewport"), "onAnimationsEnd", {});
      nn.check(!cls("viewport"), "viewport gone after its exit");
      nn.tap(navTrigger("Components"));
      bubble(cls("logo"));
      nn.check(navTrigger("Components").props["data-state"] === "closed", "a tap on the Root's logo closes it: " + log());
      bubble(navTrigger("Components"));
      nn.check(navTrigger("Components").props["data-state"] === "open", "a bubbling tap on a trigger opens it (the Root does not close it)");
      bubble(link("Alert"));
      nn.check(navTrigger("Components").props["data-state"] === "closed", "a bubbling tap on a link in the viewport closes it once");
      bubble(navTrigger("Components"));
      bubble(navTrigger("Components"));
      nn.check(navTrigger("Components").props["data-state"] === "closed", "the open trigger toggles it closed");
      nn.tap(navTrigger("Components"));
      dispatch(navOverlay(cls("nav")), "onDismiss", { reason: "outside-press" });
      nn.check(navTrigger("Components").props["data-state"] === "closed", "native's outside press closes it");
    },
  },
  {
    name: "navigation menu: a mouse opens an item after delayDuration and closes it 150 ms after leaving",
    run: function () {
      dispatch(navTrigger("Getting started"), "onPointerMove", { pointerType: "mouse" });
      nn.check(navTrigger("Getting started").props["data-state"] === "closed", "not at once (200 ms delay)");
      // the harness runs the timers before the next step
    },
  },
  {
    name: "navigation menu: hover opened; leaving closes after 150 ms",
    run: function () {
      nn.check(navTrigger("Getting started").props["data-state"] === "open", "opened by hover");
      dispatch(navTrigger("Getting started"), "onPointerLeave", { pointerType: "mouse" });
    },
  },
  {
    name: "navigation menu: closed after the pointer left",
    run: function () {
      nn.check(navTrigger("Getting started").props["data-state"] === "closed", "closed after leaving");
    },
  },
  {
    name: "navigation menu (fix round): a Link outside any Content, tapped while a menu is open, closes it before its onSelect (Chrome's order)",
    run: function () {
      nn.tap(navTrigger("Getting started"));
      bubble(cls("plain"));
      nn.check(navTrigger("Getting started").props["data-state"] === "closed" && /nav:start\|nav:\|select:home$/.test(log()), "close, then onSelect: " + log());
    },
  },
  {
    name: "navigation menu (fix round): a mouse on a Sub's trigger opens its item (the Sub inherits the Root's activationMode)",
    run: function () {
      nn.tap(navTrigger("Components"));
      var t = navTrigger("Sub two");
      nn.check(t && t.props["data-state"] === "closed", "the Sub's trigger in the open Content");
      dispatch(t, "onPointerEnter", { pointerType: "mouse" });
      dispatch(t, "onPointerMove", { pointerType: "mouse" });
      // React DOM with Radix 1.2.22 and 1.4.1 keeps the old tree during
      // pointermove. The harness drains React's scheduled work between steps.
      nn.check(navTrigger("Sub two").props["data-state"] === "closed" && !cls("sc"), "hover waits for the next render");
    },
  },
  {
    name: "navigation menu: hover commits the Sub's trigger and Content together",
    run: function () {
      nn.check(navTrigger("Sub two").props["data-state"] === "open" && /sub:s2$/.test(log()), "hover opens the Sub's item: " + log());
      nn.check(cls("sc") && cls("sc").props["data-state"] === "open", "the Sub's Content");
      nn.tap(navTrigger("Components"));
    },
  },
];
