// inline-scripts-and-roots fix: a page without islands (a server-only page under a root layout with the docs' theme
// script) starts JS for its document's scripts (NNHeadItem.runsScripts) and calls __nnBoot, with no island mounted:
// the theme reaches native, beforeInteractive runs after the inline ones, and the first island mounted later does not
// run them again. MAIN: no __nnBoot (only __nnMountIsland ran them), so a server-only page stayed light.
var K = "[project]/app/counter.tsx";
var script = function (attrs, text) { return { tag: "script", attrs: attrs, text: text || "" }; };
var themes = [];
var web = globalThis.__nnWeb || (globalThis.__nnWeb = {}), setRootTheme = web.setRootTheme;
web.setRootTheme = function (a, v) { themes.push(a + "=" + v); return setRootTheme && setRootTheme.apply(web, arguments); };
globalThis.__order = [];
globalThis.__scenario = [
  { name: "a page without islands: __nnBoot runs the document's scripts", run: function () {
    localStorage.setItem("theme", "dark");
    localStorage.setItem("mode", "dark");
    __test.setHead(JSON.stringify({
      head: [
        script({}, '(function(){try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}})();__order.push("h")'),
        script({}, 'document.documentElement.classList.toggle("dark", localStorage.getItem("mode") === "dark")'),
        script({ id: "nbi", "data-nscript": "beforeInteractive" }, '__order.push("n")'),
      ],
      body: [script({}, '__order.push("b")')],
    }));
    nn.check(typeof __nnBoot === "function", "islands.js has __nnBoot (the native side calls it for a page without islands)");
    if (typeof __nnBoot === "function") __nnBoot();
    nn.check(__order.join() === "h,b,n", "Chrome 157's order without an island: " + __order.join());
    nn.check(themes.indexOf("html data-theme==dark") >= 0 && themes.indexOf("class=dark") >= 0,
      "the theme reached the native documents: " + themes.join(" "));
  } },
  { name: "the first island mounted later does not run them again", run: function () {
    __nnMountIsland(-72, K, "default", "{}", 9);
    nn.check(__order.join() === "h,b,n", "once per JS context: " + __order.join());
    nn.check(nn.text(-72).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-72)));
  } },
];
