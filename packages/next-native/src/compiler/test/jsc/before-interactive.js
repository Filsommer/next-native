// next-conformance-6: next/script's beforeInteractive scripts run in the islands' JS context before the first island
// renders, as Next's app-bootstrap loadScriptsInSequence runs `self.__next_s` before it hydrates (Chrome 157 on the
// same head: a,t,b; nc6 skeptic evidence): inline text in the global scope (`<` / `&&` unmangled), a src loaded and
// evaluated in sequence (the islands wait for it), a throwing script logged and the rest run, types the browser does
// not run as classic scripts skipped (text/plain, application/ld+json, nomodule; module warns), a correct integrity run, a
// mismatched one stops every later script (a failed load), then the island renders. Other strategies, <body> scripts
// and later pages' scripts never run. MAIN: nothing ran; next-conformance-6's first cut: a,plain,ld,t,b,sri,c,d.
var K = "[project]/app/counter.tsx";
var src = function (code) { return "data:text/javascript," + encodeURIComponent(code); };
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
var warned = [];
globalThis.__order = [];
globalThis.__scenario = [
  { name: "the first island waits for the head's beforeInteractive scripts", run: function () {
    __test.setHead(JSON.stringify({
      head: globalThis.__head = [
        { tag: "meta", attrs: { charset: "utf-8" }, text: "" },
        bi({ id: "a", "data-tracking-id": "</script><script>window.__xss=true</script>" }, "__order.push('a'); window.__proofA = 1 < 2;"),
        bi({ id: "plain", type: "text/plain" }, "__order.push('plain');"),
        bi({ id: "ld", type: "application/ld+json" }, "[__order.push('ld')]"),
        bi({ id: "mod", type: "module" }, "__order.push('mod');"),
        bi({ id: "nm", nomodule: "" }, "__order.push('nm');"),
        { tag: "link", attrs: { rel: "preload", as: "script", href: "/x.js" }, text: "" },
        bi({ id: "t", src: src("__order.push('t'); var __srcVar = 7; null.boom;") }),
        bi({ id: "b", type: "text/javascript" }, "__order.push('b'); window.__proofB = 2 > 1 && 3 > 2; function __fromB() { return 'b'; }"),
        bi({ id: "ok", src: src("__order.push('ok');"), integrity: "sha256-AAAA sha384-kCTiQujkrdjrHQqO3XbKzhq3VTFgHy1KPNmpWibRKT6MKTpWVgz/SCvjlHDvgxOX", crossorigin: "anonymous" }),
        { tag: "script", attrs: { id: "after", "data-nscript": "afterInteractive" }, text: "__order.push('after');" },
        bi({ id: "sri", src: src("__order.push('sri');"), integrity: "sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", crossorigin: "anonymous" }),
        bi({ id: "c" }, "__order.push('c');"),
        bi({ id: "d" }, "__order.push('d');"),
      ],
      body: [bi({ id: "body" }, "__order.push('body');")],
    }));
    var warn = console.warn;
    console.warn = function () { warned.push(Array.prototype.map.call(arguments, String).join(" ")); };
    globalThis.__restoreWarn = function () { console.warn = warn; };
    __nnMountIsland(-60, K, "default", "{}", 6);
    nn.check(__order.join() === "a", "the inline script before the src ran at once, nothing after it yet: " + __order.join());
    nn.check(nn.text(-60) === "", "the island waits: " + JSON.stringify(nn.text(-60)));
  } },
  { name: "then the rest up to the failed load, and the island renders", run: function () {
    __restoreWarn();
    nn.check(__order.join() === "a,t,b,ok", "Chrome 157's order (a,t,b + the correct-integrity src); a mismatched integrity stops c and d: " + __order.join());
    nn.check(window.__proofA === true && window.__proofB === true, "inline text evaluated unmangled (`<`, `>`, `&&`)");
    nn.check(typeof __srcVar === "number" && typeof __fromB === "function", "the global scope, as a classic script (var / function declarations)");
    nn.check(window.__xss === undefined, "attributes are never evaluated");
    nn.check(warned.length === 3 && /next\/script mod \(beforeInteractive\): module/.test(warned[0]) && /next\/script t \(beforeInteractive\) threw/.test(warned[1])
      && /\(beforeInteractive\) did not load, later .*integrity mismatch/.test(warned[2]),
      "a module script, a throwing src, a failed integrity check: a warning each: " + JSON.stringify(warned));
    nn.check(nn.text(-60).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-60)));
    // runtime-script-ui: what every web island page runs before its first render (webview/boot.js): the classic scripts
    // native ran, in order, up to the src that failed (its attributes, inline text; a src without text)
    var boot = globalThis.__nnBootScripts.map(function (s) { return s.attrs.id + (s.text ? ":" + s.text.length : ""); });
    nn.check(boot.join() === "a:43,t,b:87,ok,sri", "the page's boot scripts: " + boot.join());
  } },
  { name: "a later page of the same root layout runs none again", run: function () {
    __test.setHead(JSON.stringify({ head: __head, body: [] }));
    __nnSetRoute(JSON.stringify({ pathname: "/later", search: "", params: {}, segments: [] }));
    __nnMountIsland(-61, K, "default", "{}", 7);
    nn.check(__order.join() === "a,t,b,ok" && nn.text(-61).indexOf("Count: 0") >= 0, "once per JS context: " + __order.join());
  } },
  // runtime-script-ui: another root layout's (Edge: (landing) -> (product), DataDome's scripts) is another document
  { name: "another root layout's beforeInteractive scripts run before its first island renders", run: function () {
    __test.setHead(JSON.stringify({ head: [bi({ id: "dd-config" }, "__order.push('cfg');"), bi({ id: "dd-tags", src: src("__order.push('tags');") })], body: [] }));
    __nnSetRoute(JSON.stringify({ pathname: "/other", search: "", params: {}, segments: [] })); // (a navigation: native sets the route first)
    __nnMountIsland(-62, K, "default", "{}", 8);
    nn.check(__order.join() === "a,t,b,ok,cfg" && nn.text(-62) === "", "the src loads, the island waits: " + __order.join() + " " + JSON.stringify(nn.text(-62)));
  } },
  { name: "then it renders", run: function () {
    nn.check(__order.join() === "a,t,b,ok,cfg,tags" && nn.text(-62).indexOf("Count: 0") >= 0, "after the src: " + __order.join());
    nn.check(__nnBootScripts.map(function (s) { return s.attrs.id; }).join() === "dd-config,dd-tags", "web island pages get its scripts");
  } },
];
