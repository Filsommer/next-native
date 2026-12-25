// inline-scripts-and-roots: an inline <script> in the server markup runs once per document before the first island
// renders, as the browser's parser runs it (Chrome 157 on the probe app: head
// inline, body inline, then next/script's beforeInteractive = "hbn"): the docs' theme script (localStorage ->
// <html data-theme>) and shadcn's class toggle reach native (setRootTheme), JSON-LD / text/plain / module / src ones do
// not run (a module warns; a src is silent: Next's own chunks are head scripts too), a throw is logged and the rest run, a later page's never run. MAIN: nothing ran.
var K = "[project]/app/counter.tsx";
var script = function (attrs, text) { return { tag: "script", attrs: attrs, text: text || "" }; };
var themes = [], warned = [];
var web = globalThis.__nnWeb || (globalThis.__nnWeb = {}), setRootTheme = web.setRootTheme;
web.setRootTheme = function (a, v) { themes.push(a + "=" + v); return setRootTheme && setRootTheme.apply(web, arguments); };
globalThis.__order = [];
globalThis.__scenario = [
  { name: "the shown page's inline scripts run before the first island, head then body, then beforeInteractive", run: function () {
    localStorage.setItem("theme", "dark");
    localStorage.setItem("mode", "dark");
    __test.setHead(JSON.stringify({
      head: [
        { tag: "meta", attrs: { charset: "utf-8" }, text: "" },
        script({}, '(function(){try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}})();__order.push("h1")'),
        script({ type: "application/ld+json" }, '{"@context":"https://schema.org"}'),
        script({ type: "text/plain" }, '__order.push("plain")'),
        script({ type: "module" }, '__order.push("mod")'),
        script({ src: "/_next/static/chunks/main.js", async: "" }),
        script({ src: "/analytics.js" }),
        script({ id: "nbi", "data-nscript": "beforeInteractive" }, '__order.push("n")'),
        script({ id: "boom" }, '__order.push("t"); null.boom'),
        script({}, 'document.documentElement.classList.toggle("dark", localStorage.getItem("mode") === "dark"); var __inlineVar = 1; __order.push("h2")'),
      ],
      body: [script({}, 'window.__boot = (window.__boot || 0) + 1; __order.push("b")'), script({ "data-nscript": "afterInteractive" }, '__order.push("after")')],
    }));
    var warn = console.warn;
    console.warn = function () { warned.push(Array.prototype.map.call(arguments, String).join(" ")); };
    __nnMountIsland(-70, K, "default", "{}", 8);
    console.warn = warn;
    nn.check(__order.join() === "h1,t,h2,b,n", "Chrome 157's order (head inline, body inline, beforeInteractive): " + __order.join());
    nn.check(themes.indexOf("html data-theme==dark") >= 0 && themes.indexOf("class=dark") >= 0,
      "the theme reached the native documents: " + themes.join(" "));
    nn.check(__nnDocument.documentElement.getAttribute("data-theme") === "dark" && __nnDocument.documentElement.classList.contains("dark"), "and <html> reads it back");
    nn.check(typeof __inlineVar === "number" && window.__boot === 1, "a classic script's global scope");
 nn.check(warned.length === 2 && /module/.test(warned[0]) && /boom.*threw/.test(warned[1]),
      "a module, a throw: a warning each (src scripts, Next's own chunks among them, silently not run): " + JSON.stringify(warned));
    nn.check(nn.text(-70).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-70)));
  } },
  { name: "once per document: a later page's inline scripts never run", run: function () {
    // (a page of the same root layout: its beforeInteractive scripts are still in the head)
    __test.setHead(JSON.stringify({ head: [script({}, '__order.push("later")'), script({ id: "nbi", "data-nscript": "beforeInteractive" }, '__order.push("n")')],
      body: [script({}, '__order.push("laterBody")')] }));
    __nnSetRoute(JSON.stringify({ pathname: "/later", search: "", params: {}, segments: [] }));
    __nnMountIsland(-71, K, "default", "{}", 9);
    nn.check(__order.join() === "h1,t,h2,b,n" && window.__boot === 1, "once per JS context: " + __order.join());
  } },
  // runtime-script-ui: another root layout (other beforeInteractive scripts) is another document, as Chrome loads it
  { name: "another document's scripts run at its first island; none runs twice", run: function () {
    __test.setHead(JSON.stringify({ head: [script({}, '__order.push("o1")'), script({ id: "obi", "data-nscript": "beforeInteractive" }, '__order.push("o")')],
      body: [script({}, 'window.__boot = (window.__boot || 0) + 1; __order.push("b")')] }));
    __nnSetRoute(JSON.stringify({ pathname: "/other", search: "", params: {}, segments: [] })); // (a navigation: native sets the route first)
    __nnMountIsland(-72, K, "default", "{}", 10);
    nn.check(__order.join() === "h1,t,h2,b,n,o1,o", "its inline and beforeInteractive scripts, not the body script it shares: " + __order.join());
    nn.check(JSON.stringify(__nnBootScripts.map(function (s) { return s.attrs.id || s.text; })) === JSON.stringify(['__order.push("o1")', 'window.__boot = (window.__boot || 0) + 1; __order.push("b")', "obi"]),
      "web island pages get that document's scripts: " + JSON.stringify(__nnBootScripts));
    __test.setHead(JSON.stringify({ head: [script({ id: "nbi", "data-nscript": "beforeInteractive" }, '__order.push("n")')], body: [] }));
    __nnSetRoute(JSON.stringify({ pathname: "/other", search: "", params: {}, segments: [] })); // (a navigation: native sets the route first)
    __nnMountIsland(-73, K, "default", "{}", 11);
    nn.check(__order.join() === "h1,t,h2,b,n,o1,o" && window.__boot === 1, "back on the first document: nothing again: " + __order.join());
  } },
];
