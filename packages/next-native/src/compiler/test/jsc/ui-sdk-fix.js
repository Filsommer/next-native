// The ui-sdk-shim skeptic's must-fix items in JavaScriptCore (ui-sdk-fix-lab.tsx.fixture), driven as native drives
// the shims: taps (onClick), the nn-overlay's native events, a native submit's onSubmit with its submitter, `invalid`.
var FIX = "[project]/app/fix.tsx [app-client] (ecmascript)";

// one island per must-fix item (a crash in one leaves the others' checks running)
var H = { host: -1, detached: -2, list: -3, ctl: -4, req: -5, form: -6, ctx: -7 };
var R = -1; // the island the current step reads
function tree() { try { return nn.tree(R); } catch (e) { return { tag: "div", props: {}, children: [] }; } }
function overlays() {
  var out = [];
  (function walk(n) { if (n.tag === "nn-overlay") out.push(n); (n.children || []).forEach(walk); })(tree());
  return out;
}
function overlay(kind, i) { return overlays().filter(function (o) { return o.props.kind === kind; })[i || 0]; }
function open(kind) { return overlays().filter(function (o) { return o.props.kind === kind && o.props.open === true; }); }
function find(pred) { var stack = [tree()]; while (stack.length) { var n = stack.shift(); if (n.tag && pred(n)) return n; stack = (n.children || []).concat(stack); } return null; }
function text(n) { return n ? nn.text(n) : ""; }
function tap(n) { if (n) nn.tap(n); else nn.check(false, "no element to tap"); }
function dispatch(node, event, payload) { return node ? __nnDispatch(node.id, event, JSON.stringify(payload || {})) : 0; }
function log() { return text(find(function (n) { return n.props["data-testid"] === "log"; })); }
function byTestId(id) { return find(function (n) { return n.props["data-testid"] === id; }); }
function slot(root, s, label) { return root ? nn.find(typeof root === "number" ? root : root.id, function (n) { return n.props["data-slot"] === s && (!label || text(n).indexOf(label) >= 0); }) : null; }
function button(label) { return find(function (n) { return (n.props.$events || []).indexOf("onClick") >= 0 && text(n).indexOf(label) >= 0; }); }
var serial = 0;
/** A native submit of `form` by `submitter`: the event along the island's path (native's first call). */
function submit(form, submitter) {
  var path = [];
  if (!form || !submitter) return 0;
  (function walk(n, chain) { var c = chain.concat([n]); if (n.id === form.id) { path = c; return true; } return (n.children || []).some(function (k) { return walk(k, c); }); })(tree(), []);
  var payload = JSON.stringify({ submitter: submitter.id, $nnTarget: form.id, $nnEvent: "submit" + ++serial }), r = 0;
  for (var i = path.length - 1; i >= 0; i--) if (((path[i].props || {}).$events || []).indexOf("onSubmit") >= 0) r |= __nnDispatch(path[i].id, "onSubmit", payload);
  return r;
}
function required(root, kind) {
  return root ? nn.find(root.id, function (n) { return n.props["data-nn-required"] === kind; }) : null;
}
function siblingRequired(testid, kind) { // a control's stand-in: its parent's child after it
  var stack = [tree()];
  while (stack.length) {
    var n = stack.shift(), kids = n.children || [];
    for (var i = 0; i < kids.length; i++) if (kids[i].props && kids[i].props["data-testid"] === testid) {
      for (var j = i + 1; j < kids.length; j++) if (kids[j].props && kids[j].props["data-nn-required"] === kind) return kids[j];
    }
    stack = kids.concat(stack);
  }
  return null;
}

globalThis.__scenario = [
  {
    name: "mount: OverlayHost renders once (its own toast region does not count as the app's)",
    run: function () {
      [["host", "OverlayHostItem"], ["detached", "DetachedItem"], ["list", "ListItem"], ["ctl", "ControllersItem"], ["req", "RequiredItem"], ["form", "FormItem"], ["ctx", "ContextItem"]]
        .forEach(function (x) { __nnMountIsland(H[x[0]], FIX, x[1], "{}"); });
      R = H.host;
      nn.check(log() === "log:none", "mounted: " + log());
      var toasters = [];
      (function walk(n) { if (n.tag === "nn-toaster") toasters.push(n); (n.children || []).forEach(walk); })(tree());
      nn.check(toasters.length === 1, "OverlayHost's toast region is there: " + toasters.length);
      // ui-sdk-shim-visual-parity fix: UI SDK's list (gap 8, expanded, fit) rides as `list`, which native applies only
      // while the cards are in flow (web.css's <ol>); the region's own config stays Base UI's pile, which an app's
      // absolutely positioned cards (shadcn on UI SDK) keep (MAIN spread the list over it: shadcn-uisdk's /c/toast)
      var vp = find(function (n) { return n.props.$nnToastViewport != null; }), c = vp ? vp.props.$nnToastViewport : {};
      nn.check(c.list && c.list.gap === 8 && c.list.expanded === true && c.list.fit === true,
        "the region's list config rides as `list`: " + JSON.stringify(c));
      nn.check(c.gap === 12 && c.peek === 12 && c.fit === undefined && c.expanded === false && c.edge === "bottom",
        "its own config is Base UI's pile: " + JSON.stringify(c));
    },
  },
  {
    name: "1. confirm(): an alert dialog through OverlayHost, resolves true on its confirm Close",
    run: function () { R = H.host; tap(button("Archive Project")); },
  },
  {
    name: "1b. confirm() → Archive",
    run: function () {
      var a = open("alert-dialog")[0] || overlays().filter(function (o) { return o.props.alert && o.props.open; })[0];
      nn.check(a && text(a).indexOf("Archive?") >= 0, "the question is an open alert dialog: " + JSON.stringify(a && a.props));
      if (a) tap(slot(a, "alert-dialog-close", "Archive"));
    },
  },
  {
    name: "1c. resolved true; a second question resolves false on Cancel",
    run: function () {
      nn.check(log() === "log:archived", "confirm resolved true: " + log());
      tap(button("Archive Project"));
    },
  },
  {
    name: "1d. Cancel",
    run: function () {
      var a = overlays().filter(function (o) { return o.props.alert && o.props.open; })[0];
      if (a) tap(slot(a, "alert-dialog-close", "Cancel"));
    },
  },
  {
    name: "1e. resolved false",
    run: function () { nn.check(log() === "log:kept", "confirm resolved false: " + log()); },
  },
  {
    name: "2. a SelectTrigger outside its Select finds it through the controller; the controller's value methods",
    run: function () { R = H.detached;
      var t = byTestId("detached-select");
      nn.check(t && t.props["data-slot"] === "select-trigger" && text(t) === "Select a status", "detached trigger with the placeholder: " + (t && text(t)));
      tap(button("Mark Done"));
      nn.check(log() === "log:set true" && text(byTestId("detached-select")) === "Done", "setValue: " + log() + " / " + text(byTestId("detached-select")));
      tap(button("Read Status"));
      nn.check(log() === "log:value done", "getValue: " + log());
      tap(button("Mark Done"));
      nn.check(log() === "log:set false", "setValue of the same value: false: " + log());
      tap(button("Clear Status"));
      tap(button("Read Status"));
      nn.check(log() === "log:value null" && text(byTestId("detached-select")) === "Select a status", "clear: " + log());
      tap(byTestId("detached-select"));
      var sel = overlay("select");
      nn.check(sel && sel.props.open === true && byTestId("detached-select").props.$nnTrigger === sel.props.for, "the detached trigger opens its select and anchors it");
      tap(slot(sel, "select-item", "Todo"));
      nn.check(text(byTestId("detached-select")) === "Todo" && overlay("select").props.open === false, "an item chosen: " + text(byTestId("detached-select")));
      tap(button("Open and Wait"));
    },
  },
  {
    name: "2b. controller.open() resolves when it closes",
    run: function () {
      var sel = overlay("select");
      nn.check(sel.props.open === true, "opened by the controller");
      tap(slot(sel, "select-item", "Done"));
    },
  },
  {
    name: "2c. resolved",
    run: function () {
      nn.check(log() === "log:closed item-press done", "open() resolved: " + log());
      var tips = [];
      (function walk(n) { if (n.props && n.props["data-slot"] === "tooltip-trigger") tips.push(n); (n.children || []).forEach(walk); })(tree());
      var tip = overlay("tooltip");
      nn.check(tips.length === 2 && tip && tips[0].props.$nnTrigger === tip.props.for && tips[1].props.$nnTrigger === tip.props.for,
        "detached tooltip triggers anchor the tooltip their controller connects: " + tips.length);
    },
  },
  {
    name: "3. SelectList's function children get the list state (items)",
    run: function () { R = H.list;
      var list = byTestId("virtual-list");
      var items = [];
      (function walk(n) { if (n.props && n.props["data-slot"] === "select-item") items.push(n); (n.children || []).forEach(walk); })(list || { children: [] });
      nn.check(list && items.length === 5 && text(items[0]) === "Item 0", "rows from state.items: " + items.length);
    },
  },
  {
    name: "4. controllers from @ui-sdk/core drive the shims (reason imperative)",
    run: function () { R = H.ctl;
      tap(button("Toggle Wifi"));
      nn.check(log() === "log:Off (imperative)" && byTestId("wifi").props["aria-checked"] === false, "switch: " + log());
      tap(button("Own Switch"));
      nn.check(log() === "log:own true" && byTestId("own").props["aria-checked"] === true, "the shim's createSwitchController: " + log());
      tap(button("Toggle Updates"));
      nn.check(log() === "log:checkbox true imperative" && byTestId("updates").props["aria-checked"] === true, "checkbox: " + log());
      tap(button("Set Toppings"));
      nn.check(log() === "log:group true" && byTestId("topping-b").props["aria-checked"] === true, "checkbox group: " + log());
      tap(button("Expand all"));
      nn.check(log() === "log:all true" && text(tree()).indexOf("panel w1") >= 0 && text(tree()).indexOf("panel w2") >= 0, "accordion openAll: " + log());
      tap(button("Select t2"));
      nn.check(log() === "log:tab true" && text(tree()).indexOf("second tab") >= 0, "tabs select: " + log());
      tap(button("Core Dialog"));
      var d = overlays().filter(function (o) { return o.props.kind === "dialog" && o.props.open && text(o).indexOf("core dialog content") >= 0; })[0];
      nn.check(d, "a dialog opened by @ui-sdk/core's createDialogController");
      if (d) { dispatch(d, "onDismiss", { reason: "outside-press" }); }
    },
  },
  {
    name: "4b. the core dialog controller's open() resolved",
    run: function () { nn.check(log() === "log:core dialog outside-press", "core dialog: " + log()); },
  },
  {
    name: "5. required controls render a native stand-in the form validates (unnamed, checked while they have a value)",
    run: function () { R = H.req;
      var form = byTestId("required-form");
      var terms = siblingRequired("terms", "checkbox"), two = siblingRequired("two-factor", "checkbox");
      nn.check(terms && terms.tag === "input" && terms.props.type === "checkbox" && terms.props.required === true && terms.props.checked === false && terms.props.name === undefined,
        "Checkbox required: " + JSON.stringify(terms && terms.props));
      nn.check(two && two.props.checked === false && two.props.required === true, "Switch required: " + JSON.stringify(two && two.props));
      var radio = required(form, "radio"), sel = required(form, "select");
      nn.check(radio && radio.tag === "input" && radio.props.type === "radio" && radio.props.checked === false, "RadioGroup required: " + JSON.stringify(radio && radio.props));
      nn.check(sel && sel.tag === "select" && sel.props.value === "" && sel.props.required === true, "Select required: " + JSON.stringify(sel && sel.props));
      // a Select in a Field: the Field's name submits, its label names the trigger (Chrome's select/react/invalid.tsx)
      var trig = byTestId("country"), lab = byTestId("country-label");
      var hid = nn.find(form.id, function (n) { return n.tag === "input" && n.props.type === "hidden" && n.props.name === "country"; });
      nn.check(hid && hid.props.value === "", "the Field's name on the Select: " + JSON.stringify(hid && hid.props));
      nn.check(trig && lab && trig.props.id && trig.props.id === (lab.props.htmlFor || lab.props["for"]) && trig.props["aria-labelledby"] === lab.props.id &&
        trig.props["data-required"] === "" && trig.props["data-slot"] === "select-trigger", "the Field's control is the trigger: " + JSON.stringify([trig && trig.props, lab && lab.props]));
      var group = siblingRequired("topping-x", "checkbox") || nn.find(form.id, function (n) { return n.props["data-nn-required"] === "checkbox" && n !== terms; });
      tap(byTestId("terms"));
      tap(byTestId("two-factor"));
      tap(nn.find(form.id, function (n) { return (n.props.$events || []).indexOf("onClick") >= 0 && text(n) === "SMS"; }));
      tap(byTestId("topping-x"));
      var after = [siblingRequired("terms", "checkbox"), siblingRequired("two-factor", "checkbox"), required(byTestId("required-form"), "radio")];
      nn.check(after.every(function (n) { return n && n.props.checked === true; }), "checked once they have a value: " + JSON.stringify(after.map(function (n) { return n && n.props.checked; })));
      var inputs = [];
      (function walk(n) { if (n.props && n.props["data-nn-required"] === "checkbox") inputs.push(n); (n.children || []).forEach(walk); })(byTestId("required-form"));
      nn.check(inputs.length === 3 && inputs.every(function (n) { return n.props.checked === true; }), "the required group's stand-in too: " + inputs.length);
      // native's `invalid` on the stand-in reaches the control's Field (its FieldError shows)
      tap(byTestId("terms"));
      dispatch(siblingRequired("terms", "checkbox"), "onInvalid");
      var field = byTestId("terms-field");
      // (this harness has no native validation: the stand-in reads valid, so the revealed Field shows data-valid)
      nn.check(field && (field.props["data-invalid"] !== undefined || field.props["data-valid"] !== undefined),
        "the Field heard the stand-in's `invalid`: " + JSON.stringify(field && field.props));
    },
  },
  {
    name: "6. <form method=\"dialog\"> in a Dialog closes it with the submitter's value",
    run: function () { R = H.form;
      tap(button("New Article"));
      var d = overlays().filter(function (o) { return o.props.kind === "dialog" && o.props.open; })[0];
      var form = d && nn.find(d.id, function (n) { return n.props["data-testid"] === "article-form"; });
      var post = form && nn.find(form.id, function (n) { return n.tag === "button" && text(n) === "Post"; });
      var draft = form && nn.find(form.id, function (n) { return n.tag === "button" && text(n) === "Save Draft"; });
      var r = submit(form, post);
      nn.check(open("dialog").length === 1 && !(r & 4), "a formmethod=post submitter does not close it: " + r);
      r = submit(form, draft);
      nn.check((r & 4) && open("dialog").length === 0 && log() === "log:saved as draft", "closed, returnValue draft, submit prevented: " + log() + " " + r);
    },
  },
  {
    name: "7. onPayloadChange: a trigger's payload, then the controller's",
    run: function () {
      tap(find(function (n) { return n.props["aria-label"] === "Edit Hollis"; }));
      nn.check(log() === "log:editing Hollis" && open("popover").length === 1, "trigger payload: " + log());
      var p = open("popover")[0];
      var mf = nn.find(p.id, function (n) { return n.props["data-testid"] === "member-form"; });
      var rr = submit(mf, nn.find(p.id, function (n) { return n.tag === "button"; }));
      nn.check(open("popover").length === 0 && (rr & 4), "the popover's method=dialog form closed it: " + rr);
      tap(find(function (n) { return n.props["aria-label"] === "Edit Wren"; }));
      nn.check(log() === "log:editing Wren", "another trigger's payload: " + log());
      dispatch(open("popover")[0], "onDismiss", { reason: "outside-press" });
      tap(button("Edit Kofi"));
      nn.check(log() === "log:editing Kofi", "controller.open({ payload }): " + log());
    },
  },
  {
    name: "8. a MenuContextTrigger inside the app's own component (shadcn's UI SDK ContextMenuTrigger): a context menu",
    run: function () {
      R = H.ctx;
      var menus = overlays().map(function (o) { return o.props.kind; });
      nn.check(menus.length === 1 && menus[0] === "context-menu", "the menu's kind: " + menus.join(","));
      var area = find(function (n) { return n.props["data-slot"] === "menu-context-trigger"; });
      nn.check(!!area && area.props.$nnTrigger === overlays()[0].props.for, "its area triggers it: " + (area && area.props.$nnTrigger));
    },
  },
];
// an exception in a step (a crashed island's missing parts) fails that step's checks, the others still run
globalThis.__scenario.forEach(function (step) {
  var run = step.run;
  step.run = function () { try { run(); } catch (e) { nn.check(false, "step threw: " + e); } };
});
