// The dev highlight's client side (inspect.test.ts): __nnHighlightShims for a mounted island on Base UI shims.
function by(cls) { return nn.find(-1, function (n) { return (n.props.className || "").split(" ").indexOf(cls) >= 0; }); }

globalThis.__scenario = [
  {
    name: "mount",
    run: function () {
      __nnMountIsland(-1, "[project]/app/card.tsx", "default", "{}", 1);
      nn.check(nn.text(-1).indexOf("Open") >= 0, "rendered: " + nn.text(-1));
    },
  },
  {
    name: "shim-drawn elements",
    run: function () {
      var shims = JSON.parse(__nnHighlightShims());
      var trigger = by("trigger"), sw = by("switch"), thumb = by("thumb");
      nn.check(trigger && /^base-ui\/dialog\.js › /.test(shims[trigger.id]), "the trigger: " + JSON.stringify(shims) + " " + (trigger && trigger.id));
      nn.check(sw && /^base-ui\/controls\.js › /.test(shims[sw.id]), "the switch: " + shims[sw && sw.id]);
      nn.check(thumb && shims[thumb.id], "the switch's thumb: " + shims[thumb && thumb.id]);
      nn.check(!shims[by("mine").id] && !shims[by("label").id], "the app's own elements are not");
      nn.check(!shims[by("own").id], "a render={<a/>} element is the app's: " + shims[by("own").id]);
    },
  },
];
