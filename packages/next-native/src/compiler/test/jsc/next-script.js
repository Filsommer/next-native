// next-script-strategies: next/script's afterInteractive / lazyOnload scripts and their callbacks natively, in the order
// Next 16.4's client loader gives them in Chrome 157 (shims/next-script.js):
// inline code runs after its onReady, a src runs then onLoad(event) then onReady, another id of a loaded src gets onLoad
// without an event, a failed load / integrity mismatch calls onError(event), a src that throws (a DOM it lacks) still
// loads, non-JavaScript types and worker never run, lazyOnload after the rest; `document` is document-lite with
// `currentScript` set while a script runs; a remount calls onReady again and runs nothing again; a server component's
// <Script> (its inline code as `children`, FlightTreeBuilder nextScript) runs the same way. MAIN: nothing ran.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
globalThis.__log = [];
var warned = [];
var log = function () { return __log.join(" "); };
globalThis.__scenario = [
  { name: "mount: inline scripts run at the mount's effects, after their onReady", run: function () {
    var warn = console.warn;
    console.warn = function () { warned.push(Array.prototype.map.call(arguments, String).join(" ")); };
    globalThis.__restoreWarn = function () { console.warn = warn; };
    __nnMountIsland(-1, LAB, "default", "{}");
    nn.check(log() === "ready:inline-a run:inline-a cs:park-ui.com:[object DOMStringMap]:park-ui.com::object ready:plain key:document:9",
      "inline in effect order, onReady first, currentScript and document-lite, text/plain not run, a property key kept: " + log());
  } },
  { name: "then the src loads and lazyOnload", run: function () {
    __restoreWarn();
    var l = log();
    nn.check(/run:b load:b ready:b .*load:dup:undefined/.test(l) && l.indexOf("ready:dup") < 0, "a src: run, onLoad, onReady; another id of it: onLoad without an event once it loaded (no onReady): " + l);
    nn.check(/run:needs-dom load:needs-dom:load:true:afterInteractive/.test(l) && l.indexOf("error:needs-dom") < 0, "a src that throws still loaded (onLoad(event), this = the element): " + l);
    nn.check(/error:missing:error/.test(l) && l.indexOf("load:missing") < 0, "a failed load: onError(event) only: " + l);
    nn.check(/error:sri/.test(l) && l.indexOf("run:sri") < 0, "an integrity mismatch: onError, not run: " + l);
    nn.check(/error:mod/.test(l) && l.indexOf("run:mod") < 0, "a module src: not run natively, onError: " + l);
    nn.check(l.indexOf("run:plain") < 0 && l.indexOf("run:worker") < 0, "text/plain and worker never run: " + l);
    nn.check(/ready:lazy run:lazy$/.test(l), "lazyOnload last, after the src loads in flight (the window's load): " + l);
    nn.check(typeof __fromB === "number", "the global scope (var)");
    nn.check(warned.some(function (w) { return /needs-dom|data:text/.test(w) && /threw/.test(w); }) && warned.some(function (w) { return /missing\.js \(afterInteractive\) did not load/.test(w); }),
      "a warning for the throwing script and the failed load: " + JSON.stringify(warned));
  } },
  { name: "unmount", run: function () { __log.length = 0; nn.tap(nn.byText(-1, "toggle")); } },
  { name: "a remount: onReady again, nothing runs or loads again", run: function () {
    nn.tap(nn.byText(-1, "toggle"));
  } },
  { name: "checked", run: function () {
    nn.check(log() === "ready:inline-a ready:b", "LoadCache: " + log());
    __log.length = 0;
    __nnMountIsland(-2, LAB, "ServerScript", JSON.stringify({ id: "srv", children: "__log.push('run:srv:' + document.currentScript.id)", "data-x": "1" }));
    __nnMountIsland(-3, LAB, "ServerScript", JSON.stringify({ strategy: "lazyOnload", dangerouslySetInnerHTML: { __html: "__log.push('run:srv-lazy')" } }));
  } },
  { name: "a server component's scripts", run: function () {
    nn.check(log() === "run:srv:srv run:srv-lazy", "inline as children / dangerouslySetInnerHTML: " + log());
  } },
];
