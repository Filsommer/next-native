// next-conformance-6: a beforeInteractive src that fails to load (network error here; an HTTP error takes the same
// path) stops every later script, then the island renders (Chrome 157 on the nc6 skeptic's head without its sri script:
// a,t,b,c; d after the 404 never ran). A src of a type the browser does not run never loads either (no load / error
// event): it stops the sequence too.
var K = "[project]/app/counter.tsx";
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
globalThis.__order = [];
globalThis.__scenario = [
  { name: "mount", run: function () {
    __test.setHead(JSON.stringify({ head: [
      bi({ id: "c" }, "__order.push('c');"),
      bi({ id: "f", src: "ftp://example.invalid/missing.js" }),
      bi({ id: "d" }, "__order.push('d');"),
    ], body: [] }));
    __nnMountIsland(-60, K, "default", "{}", 6);
  } },
  { name: "a failed load stops the rest", run: function () {
    nn.check(__order.join() === "c", "d after the failed load never ran: " + __order.join());
    nn.check(nn.text(-60).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-60)));
  } },
];
