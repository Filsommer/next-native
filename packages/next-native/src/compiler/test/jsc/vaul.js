// The vaul shim (src/runtime/shims/vaul.js) in JavaScriptCore, driven the way native drives it: taps (onClick), the
// nn-overlay's native events (onDismiss, onClosed, onSnapPointChange). The harness drains timers between steps: vaul's
// 500 ms onAnimationEnd and snap point reset show in the next step.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";

function overlays() {
  var out = [];
  (function walk(n) {
    if (n.tag === "nn-overlay") out.push(n);
    (n.children || []).forEach(walk);
  })(nn.tree(-1));
  return out;
}
function overlay(title) { return overlays().filter(function (o) { return nn.text(o).indexOf(title) >= 0; })[0]; }
function dispatch(node, event, payload) { return __nnDispatch(node.id, event, JSON.stringify(payload || {})); }
function log() { return nn.text(nn.find(-1, function (n) { return n.props["data-testid"] === "log"; })); }
function part(root, p) { return nn.find(root.id, function (n) { return n.props.$nnPart === p; }); }
function pageOverlay() { return nn.find(-1, function (n) { return n.props.className === "page-ov"; }); }
function attr(root, a) { return nn.find(root.id, function (n) { return n.props[a] !== undefined; }); }

globalThis.__scenario = [
  {
    name: "a drawer opens as a native drawer sheet: kind drawer, no system grabber, vaul's and Radix's attributes",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(overlays().length === 0, "closed drawers render no nn-overlay");
      nn.check(!pageOverlay(), "an Overlay outside its Portal (vaul's snap points example): nothing covers the closed page");
      var t = nn.byText(-1, "Open plain");
      nn.check(t.props["aria-haspopup"] === "dialog" && t.props["data-state"] === "closed" && t.props.$nnTrigger, "trigger: " + JSON.stringify(t.props));
      nn.tap(t);
      var o = overlay("Plain");
      nn.check(o && o.props.kind === "drawer" && o.props.open === true && o.props.modal === true && o.props.dismissible === true && o.props.grabber === false && o.props.keepsHeight === true,
        "nn-overlay: " + JSON.stringify(o && o.props));
      nn.check(o.props.snapPoints === undefined && o.props.fadeFrom === undefined, "no snap points");
      var popup = part(o, "popup");
      nn.check(popup.props.role === "dialog" && popup.props["data-vaul-drawer"] === "" && popup.props["data-vaul-drawer-direction"] === "bottom" &&
        popup.props["data-state"] === "open" && popup.props["data-vaul-snap-points"] === "false" && popup.props.className === "c", "content: " + JSON.stringify(popup.props));
      var title = nn.find(o.id, function (n) { return n.tag === "h2"; });
      nn.check(title && popup.props["aria-labelledby"] === title.props.id, "named by its Title");
      var back = part(o, "backdrop");
      nn.check(back && back.props["data-vaul-overlay"] === "" && back.props.className === "ov", "overlay: " + JSON.stringify(back && back.props));
      var handle = attr(o, "data-vaul-handle");
      nn.check(handle && handle.props["aria-hidden"] === "true" && !handle.props.style, "handle: no inline look: " + JSON.stringify(handle && handle.props));
      // vaul's look: its handle rules as a run-time <style> in the head (as vaul's __insertCSS), in the cascade with the app's
      var sheets = [].slice.call(__nnDocument.head.querySelectorAll("style")).map(function (s) { return s.textContent; });
      nn.check(sheets.some(function (t) { return t.indexOf("[data-vaul-handle]{display:block;position:relative;opacity:.7;background:#e2e2e4") === 0; }), "vaul's handle rules in the head: " + sheets.length);
      nn.check(log() === "open true", "onOpenChange(true): " + log());
    },
  },
  {
    name: "a swipe closes it: onClose, onOpenChange(false) (vaul's order); unmounted when native reports closed",
    run: function () {
      var o = overlay("Plain");
      dispatch(o, "onDismiss", { reason: "swipe" });
      nn.check(overlay("Plain").props.open === false, "closing");
      nn.check(log() === "open true|end true|close|open false", "events (onAnimationEnd(true) 500 ms after opening): " + log());
      dispatch(overlay("Plain"), "onClosed");
      nn.check(!overlay("Plain"), "unmounted");
    },
  },
  {
    name: "onAnimationEnd 500 ms after each change; Close closes it",
    run: function () {
      nn.check(log() === "open true|end true|close|open false|end false", "onAnimationEnd: " + log());
      nn.tap(nn.byText(-1, "Open plain"));
      nn.tap(nn.byText(overlay("Plain").id, "Done"));
      nn.check(overlay("Plain").props.open === false, "Close");
      dispatch(overlay("Plain"), "onClosed");
    },
  },
  {
    name: "snap points: detents, the active one, fadeFrom; a native settle sets the app's own value; the Handle cycles",
    run: function () {
      nn.tap(nn.byText(-1, "Open snaps"));
      var o = overlay("Snaps");
      nn.check(JSON.stringify(o.props.snapPoints) === '["0.4","500px","1"]' && o.props.snapPoint === "0.4" && o.props.fadeFrom === 2,
        "nn-overlay: " + JSON.stringify(o.props));
      nn.check(part(o, "popup").props["data-vaul-snap-points"] === "true", "data-vaul-snap-points");
      nn.check(!pageOverlay(), "open: the Overlay outside the Portal stays out of the page (the sheet's own scrim)");
      nn.check(part(o, "backdrop").props["data-vaul-snap-points-overlay"] === "false", "not faded at the first snap point");
      dispatch(o, "onSnapPointChange", { index: 1, snapPoint: "500px" });
      nn.check(overlay("Snaps").props.snapPoint === "500px" && /\|sopen true\|snap 500px$/.test(log()), "settled on 500px: " + log());
      var handle = attr(overlay("Snaps"), "data-vaul-handle");
      nn.check(handle.props.className === "mine" && !handle.props.style, "an app-styled handle: its own look");
      nn.tap(handle);
      nn.check(overlay("Snaps").props.snapPoint === "1" && part(overlay("Snaps"), "backdrop").props["data-vaul-snap-points-overlay"] === "true", "the handle's tap: the next one, faded in");
      nn.tap(attr(overlay("Snaps"), "data-vaul-handle"));
      nn.check(overlay("Snaps").props.open === false && /\|snap 1\|sopen false$/.test(log()), "the handle's tap at the last closes: " + log());
      dispatch(overlay("Snaps"), "onClosed");
    },
  },
  {
    name: "the first snap point again 500 ms after closing",
    run: function () {
      nn.check(/\|sopen false\|snap 0.4$/.test(log()), "reset: " + log());
    },
  },
  {
    name: "dismissible={false}: Close, Escape and swipes do nothing (prevented); the app closes it",
    run: function () {
      nn.tap(nn.byText(-1, "Lock"));
      var o = overlay("Locked");
      nn.check(o && o.props.open === true && o.props.dismissible === false, "open, not dismissible: " + JSON.stringify(o && o.props));
      var before = log();
      nn.tap(nn.byText(o.id, "Try close"));
      nn.check(overlay("Locked").props.open === true && log() === before, "Close does nothing");
      var r = dispatch(overlay("Locked"), "onDismiss", { reason: "escape-key" });
      nn.check(overlay("Locked").props.open === true && (r & 4) && log() === before, "Escape / back: kept open, prevented (" + r + ")");
      nn.tap(nn.byText(overlay("Locked").id, "Unlock"));
      nn.check(overlay("Locked").props.open === false, "the app's open={false}");
      dispatch(overlay("Locked"), "onClosed");
    },
  },
  {
    name: "modal={false}: a persistent sheet with no Overlay",
    run: function () {
      nn.tap(nn.byText(-1, "Open persistent"));
      var o = overlay("Persistent");
      nn.check(o && o.props.modal === false && !part(o, "backdrop") && o.props.fadeFrom === 1 && JSON.stringify(o.props.snapPoints) === '["148px","1"]',
        "nn-overlay: " + JSON.stringify(o && o.props));
      var before = log();
      var r = dispatch(o, "onDismiss", { reason: "outside-press" });
      nn.check(overlay("Persistent").props.open === true && (r & 4) && log() === before, "a tap on the page keeps it up, prevented (vaul's non-modal outside press) (" + r + "): " + log());
      dispatch(overlay("Persistent"), "onDismiss", { reason: "swipe" });
      nn.check(overlay("Persistent").props.open === false && /\|popen false$/.test(log()), "a swipe down still closes it: " + log());
    },
  },
];
