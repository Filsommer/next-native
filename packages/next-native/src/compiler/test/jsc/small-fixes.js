// shim-small-fixes: react-textarea-autosize's shim (runtime/shims/react-textarea-autosize.js) over native `field-sizing:
// content`; document-lite's <a download> with a Blob's object URL and its contextless <canvas> (runtime/web/document.js).
// The harness's "style" op answers line-height 20px and the inline style's box sides; "rect" answers __test.setRect.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function el(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function put(id, offsetHeight, contentHeight) {
  __test.setRect(el(id).id, JSON.stringify({ connected: true, x: 0, y: 0, width: 300, height: offsetHeight, offsetWidth: 300, offsetHeight: offsetHeight, contentWidth: 282, contentHeight: contentHeight }));
}
globalThis.__scenario = [
  {
    name: "mount",
    run: function () {
      globalThis.__lab = __nnMountIsland(-1, LAB, "default", "{}");
      nn.check(el("chat").props.style.fieldSizing === "content", "a textarea that grows with its text: " + JSON.stringify(el("chat").props.style));
    },
  },
  {
    name: "sized from its computed style",
    run: function () {
      var s = el("chat").props.style, c = el("capped").props.style;
      nn.check(s.minHeight === "calc(2lh + 18px)" && s.maxHeight === "calc(4lh + 18px)", "border-box: rows of lh plus padding and border: " + s.minHeight + " / " + s.maxHeight);
      nn.check(c.minHeight === "calc(1lh + 0px)" && c.maxHeight === "calc(1lh + 0px)", "content-box, maxRows below minRows wins: " + c.minHeight + " / " + c.maxHeight);
      put("chat", 58, 40);
      put("capped", 20, 20);
      __webTest.emit("layout", "{}");
    },
  },
  { name: "the observer's first check", run: function () {} },
  {
    name: "onHeightChange: the border box, then each change",
    run: function () {
      nn.check(__heights.join(" ") === "58/20", "on mount: " + __heights.join(" "));
      put("chat", 78, 60);
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "grown a line",
    run: function () {
      nn.check(__heights.join(" ") === "58/20 78/20", "a line more: " + __heights.join(" "));
      __webTest.emit("layout", "{}");
    },
  },
  {
    name: "the same height again, a download, a canvas",
    run: function () {
      nn.check(__heights.length === 2, "no report without a change: " + __heights.join(" "));
      var url = URL.createObjectURL(new Blob(["a,b\n1,2"], { type: "text/csv" }));
      var a = __nnDocument.createElement("a");
      a.href = url; a.download = "table.csv";
      __nnDocument.body.appendChild(a); a.click(); __nnDocument.body.removeChild(a);
      URL.revokeObjectURL(url);
      var shared = __webTest.calls().filter(function (c) { return c.indexOf("share") === 0; });
      nn.check(shared.length === 1 && shared[0] === "share file=data:text/csv;base64," + btoa("a,b\n1,2") + " name=table.csv", "the Blob's bytes to the share sheet: " + shared.join(" | "));
      var canvas = __nnDocument.createElement("canvas");
      nn.check(canvas.getContext("2d") === null && canvas.toDataURL() === "data:,", "a canvas without a 2D context");
      __nnUnmountIsland(__lab);
    },
  },
];
