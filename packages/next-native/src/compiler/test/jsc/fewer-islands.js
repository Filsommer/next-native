// fewer-web-islands: shadcn's former web islands natively (test/fewer-islands.test.ts): Base UI's PreviewCard (long-press),
// Menubar, NavigationMenu shims, the input-otp shim, and the host members cmdk / react-day-picker / @shadcn/react use
// (querySelectorAll in the DOM's order after appendChild moves, Node constants, document.activeElement).
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function overlays(kind) {
  var out = [];
  (function walk(n) { if (n.tag === "nn-overlay" && (!kind || n.props.kind === kind)) out.push(n); (n.children || []).forEach(walk); })(nn.tree(-1));
  return out;
}
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function log() { return nn.text(byTestId("log")); }
function byClass(c) { return nn.find(-1, function (n) { return n.props.className === c; }); }
function cardOverlay() { return overlays("popover").filter(function (o) { return nn.find(o.id, function (n) { return n.props.className === "card"; }); })[0]; }
function navOverlay() { return overlays("popover").filter(function (o) { return nn.find(o.id, function (n) { return n.props.className === "nav-popup"; }); })[0]; }
function items() { return byTestId("list").children.map(function (c) { return c.props["data-item"]; }).join(""); }

globalThis.__scenario = [
  {
    name: "hover card: a tap follows the link, opens nothing; a long-press starts",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var t = byClass("card-trigger");
      nn.check(t && t.tag === "a" && t.props.href === "/u/next" && t.props.$nnTrigger, "PreviewCard.Trigger: an <a> carrying $nnTrigger: " + JSON.stringify(t && t.props));
      nn.tap(t);
      nn.check(!cardOverlay() && log() === "log:none", "a tap opens no card: " + log());
      dispatch(t, "onPointerDown", { pointerType: "touch", buttons: 1 });
    },
  },
  {
    name: "hover card: open after the long-press (500 ms); the tap that ends it is not the link's; a tap outside closes",
    run: function () {
      var o = cardOverlay();
      nn.check(o && o.props.open === true && log() === "log:card true trigger-press", "open, anchored as a popover: " + log());
      var t = byClass("card-trigger");
      nn.check(o.props.for === t.props.$nnTrigger && t.props["data-popup-open"] === "", "the overlay is the trigger's");
      dispatch(t, "onPointerUp", { pointerType: "touch" });
      var r = dispatch(t, "onClick", {});
      nn.check(r & 4, "the click after the long-press is prevented (no navigation): " + r);
      dispatch(o, "onDismiss", { reason: "outside-press" });
      nn.check(cardOverlay().props.open === false && log() === "log:card false outside-press", log());
      dispatch(cardOverlay(), "onClosed");
      nn.check(!cardOverlay(), "unmounted once closed");
    },
  },
  {
    name: "menubar: a role=menubar row; its menus are the Menu shim's",
    run: function () {
      var bar = byClass("bar");
      nn.check(bar && bar.props.role === "menubar" && bar.props["data-orientation"] === "horizontal" && bar.props["aria-orientation"] === "horizontal", JSON.stringify(bar && bar.props));
      var menu = overlays("menu")[0];
      nn.check(menu && nn.find(bar.id, function (n) { return n.props.$nnTrigger === menu.props.for; }), "the File trigger opens the menu");
      nn.tap(nn.byText(bar.id, "File"));
      nn.check(overlays("menu")[0].props.open === true, "File opens its menu");
      nn.tap(nn.byText(overlays("menu")[0].id, "New tab"));
      nn.check(log() === "log:new tab" && overlays("menu")[0].props.open === false, log());
    },
  },
  {
    name: "navigation menu: a tap opens the item's content in the viewport, anchored to its trigger; another switches; again closes",
    run: function () {
      var nav = byClass("nav");
      nn.check(nav && nav.tag === "nav" && !navOverlay(), "a <nav>, nothing presented at rest");
      nn.check(nn.text(nav).indexOf("Introduction") < 0, "the content renders nothing in its item");
      var docs = nn.byText(nav.id, "Docs");
      nn.check(docs.tag === "a" && docs.props["data-active"] === "" && docs.props["aria-current"] === "page", "an active link");
      var start = nn.byText(nav.id, "Getting started");
      nn.tap(start);
      var o = navOverlay();
      start = nn.byText(nav.id, "Getting started");
      nn.check(o && o.props.open === true && log() === "log:nav start", "open: " + log());
      nn.check(start.props.$nnTrigger === o.props.for && start.props["data-popup-open"] === "" && start.props["aria-expanded"] === true, "anchored to the open trigger");
      var pos = nn.find(o.id, function (n) { return n.props.$nnPart === "positioner"; });
      nn.check(pos.props["data-instant"] === "", "first placement must not transition from the portal origin");
      var icon = nn.find(start.id, function (n) { return n.tag === "span"; });
      nn.check(icon && icon.props["data-popup-open"] === "", "the icon follows it");
      var vp = nn.find(o.id, function (n) { return n.props.className === "nav-viewport"; });
      nn.check(vp && vp.props.$nnPart === "viewport" && nn.text(vp) === "Introduction", "the viewport shows the content: " + (vp && nn.text(vp)));
      var content = nn.find(vp.id, function (n) { return n.props.className === "content"; });
      nn.check(content && content.props["data-open"] === "", "the content's div, data-open");
      nn.tap(nn.byText(nav.id, "More"));
      o = navOverlay();
      vp = nn.find(o.id, function (n) { return n.props.className === "nav-viewport"; });
      nn.check(nn.text(vp) === "FAQ" && nn.byText(nav.id, "More").props.$nnTrigger === o.props.for && !nn.byText(nav.id, "Getting started").props.$nnTrigger,
        "More switches content and anchor: " + nn.text(vp));
      nn.tap(nn.byText(vp.id, "FAQ"));
      nn.check(navOverlay().props.open === false && log() === "log:nav null", "a closeOnClick link closes it: " + log());
      dispatch(navOverlay(), "onClosed");
      nn.tap(nn.byText(nav.id, "Getting started"));
      nn.tap(nn.byText(nav.id, "Getting started"));
      nn.check(navOverlay().props.open === false, "the open trigger again closes it");
      dispatch(navOverlay(), "onClosed");
    },
  },
  {
    name: "input-otp: a native field over the slots; digits fill them, letters are dropped, onComplete",
    run: function () {
      var input = nn.find(-1, function (n) { return n.tag === "input" && n.props["data-input-otp"] === true; });
      var box = byClass("otp");
      nn.check(input && box && box.props.style.position === "relative" && input.props.style.color === "transparent" && input.props.maxLength === 4 && input.props.inputMode === "numeric",
        "the package's layout: " + JSON.stringify(input && input.props.style));
      nn.check(input.props.autoComplete === "one-time-code" && input.props.pattern === "^\\d+$", "one-time-code, the pattern");
      dispatch(input, "onFocus", {});
      var slots = function () { return nn.tree(box.id).children.filter(function (c) { return c.props["data-slot"] === "otp"; }); };
      nn.check(slots().length === 4 && slots()[0].props["data-active"] === true, "focused: the first slot active");
      __test.setValue(input.id, "12");
      dispatch(input, "onChange", {});
      nn.check(nn.text(slots()[0]) === "1" && nn.text(slots()[1]) === "2" && slots()[2].props["data-active"] === true && nn.text(slots()[2]) === "|", "two digits, the third active with the fake caret");
      __test.setValue(input.id, "12x");
      dispatch(input, "onChange", {});
      nn.check(nn.text(slots()[2]) === "|", "a letter is dropped");
      __test.setValue(input.id, "1234");
      dispatch(input, "onChange", {});
      nn.check(log() === "log:otp 1234", "onComplete: " + log());
    },
  },
  {
    name: "document.activeElement: the focused field, else <body>",
    run: function () {
      nn.tap(nn.byText(-1, "Active"));
      nn.check(nn.text(byTestId("first")) === "first:true:INPUT", "the OTP field: " + nn.text(byTestId("first")));
      var input = nn.find(-1, function (n) { return n.tag === "input" && n.props["data-input-otp"] === true; });
      dispatch(input, "onBlur", {});
      nn.tap(nn.byText(-1, "Active"));
      nn.check(nn.text(byTestId("first")) === "first:false:BODY", "after blur: " + nn.text(byTestId("first")));
    },
  },
  {
    name: "cmdk's sort: appendChild moves the views, querySelectorAll and the siblings follow the DOM's order",
    run: function () {
      nn.check(items() === "bca", "React's order: " + items());
      nn.tap(nn.byText(-1, "Order"));
      nn.check(nn.text(byTestId("first")) === "first:following", "Node.DOCUMENT_POSITION_FOLLOWING: " + nn.text(byTestId("first")));
      nn.tap(nn.byText(-1, "Not"));
      nn.check(nn.text(byTestId("first")) === "first:2", "cmdk's :not([aria-disabled=\"true\"]) form: " + nn.text(byTestId("first")));
      nn.tap(nn.byText(-1, "Sort"));
      nn.check(items() === "abc", "native moved them: " + items());
      nn.check(nn.text(byTestId("first")) === "first:a", "querySelector finds the first in the moved order: " + nn.text(byTestId("first")));
      nn.tap(nn.byText(-1, "Add"));
      nn.check(items() === "abc0", "React's own insert after a move: " + items());
      nn.tap(nn.byText(-1, "Sort"));
      nn.check(items() === "0abc" && nn.text(byTestId("first")) === "first:0", "sorted again: " + items());
    },
  },
];
