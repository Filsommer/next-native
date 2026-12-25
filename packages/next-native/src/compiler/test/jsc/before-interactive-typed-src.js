// next-conformance-6: a beforeInteractive src whose type is not JavaScript (the consent-manager pattern, type=text/plain)
// is never fetched or run and, without a load / error event, stops the sequence; the islands still render.
var K = "[project]/app/counter.tsx";
var src = function (code) { return "data:text/javascript," + encodeURIComponent(code); };
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
globalThis.__order = [];
globalThis.__scenario = [
  { name: "mount", run: function () {
    __test.setHead(JSON.stringify({ head: [
      bi({ id: "a" }, "__order.push('a');"),
      bi({ id: "consent", type: "text/plain", src: src("__order.push('consent');") }),
      bi({ id: "d" }, "__order.push('d');"),
    ], body: [] }));
    __nnMountIsland(-60, K, "default", "{}", 6);
  } },
  { name: "not run, the rest stopped", run: function () {
    nn.check(__order.join() === "a", "the text/plain src never ran, nor anything after it: " + __order.join());
    nn.check(nn.text(-60).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-60)));
  } },
];
