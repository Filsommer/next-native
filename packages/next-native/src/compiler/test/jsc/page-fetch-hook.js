// edge-datadome-native-fetch: a page script that replaced window.fetch (DataDome's tags.js: `x-datadome-clientid` on
// every request to the app's server, the session it renews from a response header) sees what Chrome's one window
// sends through fetch: client components' fetch(), and the runtime's own requests (route payloads, prefetches, Server
// Actions: Next's router fetches them with the window's fetch; natively NNRouteStream / NNPrefetch / NNServerActions
// go through it via NNPageFetch, here __test.routeRequest). Not XMLHttpRequest (the script hooks XHR itself; in Chrome
// an XHR never goes through window.fetch). A page fetch that throws: the request goes as it was. MAIN: the route
// request left without the header and the script never saw it; the XHR went through the script's fetch.
var K = "[project]/app/counter.tsx";
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
var HOOK = "(function () { var l = window.fetch; window.__seen = []; window.__session = 's1';" +
  "window.fetch = function (input, init) { var url = typeof input === 'string' ? input : input.url;" +
  "  __seen.push(url.replace(location.origin, '').replace(/#.*/, ''));" +
  "  if (url.indexOf('throw') >= 0) throw new Error('lab: not this one');" +
  "  init = Object.assign({}, init); var h = new Headers(init.headers || (typeof input === 'object' ? input.headers : undefined));" +
  "  h.set('x-lab-session', __session); init.headers = h;" +
  "  return l.call(this, input, init).then(function (r) { var s = r.headers.get('x-set-session'); if (s) __session = s; window.__lastStatus = r.status; return r; }); };" +
  "var o = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function () { var r = o.apply(this, arguments); this.setRequestHeader('x-lab-xhr', '1'); return r; };" +
  "})();";
var got = { routes: [] };
globalThis.__routeAnswered = function (status, body) { var j = {}; try { j = JSON.parse(body); } catch (e) {} got.routes.push({ status: status, h: j.headers || {} }); };
var keep = function (ms, done) { var t0 = Date.now(); (function k() { if (!done() && Date.now() - t0 < ms) setTimeout(k, 20); })(); };
globalThis.__scenario = [
  { name: "a client component's fetch and XHR", run: function () {
    __test.setHead(JSON.stringify({ head: [bi({ id: "hook" }, HOOK)], body: [] }));
    __nnMountIsland(-60, K, "default", "{}", 6);
    fetch("/echo").then(function (r) { return r.json(); }).then(function (j) { got.fetch = j.headers["x-lab-session"] || null; }, function (e) { got.fetch = "err " + e; });
    var x = new XMLHttpRequest(); x.open("GET", "/echo?xhr"); x.onload = function () { var h = JSON.parse(x.responseText).headers; got.xhr = [h["x-lab-xhr"] || null, h["x-lab-session"] || null]; }; x.send();
    keep(5000, function () { return got.fetch && got.xhr; });
  } },
  { name: "the runtime's route request goes through the page's fetch", run: function () {
    nn.check(got.fetch === "s1", "a client component's fetch carries the script's header: " + got.fetch);
    nn.check(JSON.stringify(got.xhr) === '["1",null]' && __seen.indexOf("/echo?xhr") < 0,
      "an XHR: the script's XHR hook, not its fetch (Chrome): " + JSON.stringify(got.xhr) + " " + JSON.stringify(__seen));
    __test.routeRequest(location.origin + "/session-echo?_rsc=a", "GET", JSON.stringify({ RSC: "1" }));
    keep(5000, function () { return got.routes.length === 1; });
  } },
  { name: "the page's fetch got the answer: its renewed session goes on the next one", run: function () {
    var r = got.routes[0] || { h: {} };
    nn.check(r.status === 200 && r.h["x-lab-session"] === "s1" && r.h.rsc === "1", "the route request carries the script's header and its own: " + JSON.stringify(r));
    nn.check(__seen.indexOf("/session-echo?_rsc=a") >= 0, "the script saw it: " + JSON.stringify(__seen));
    nn.check(__session === "renewed" && __lastStatus === 200, "the script read the answer's head: " + __session + " " + __lastStatus);
    __test.routeRequest(location.origin + "/session-echo?_rsc=b", "POST", JSON.stringify({ "Next-Action": "abc" }));
    keep(5000, function () { return got.routes.length === 2; });
  } },
  { name: "a page fetch that throws: the request goes as it was", run: function () {
    var r = got.routes[1] || { h: {} };
    nn.check(r.status === 200 && r.h["x-lab-session"] === "renewed" && r.h["next-action"] === "abc", "the next one: the renewed session: " + JSON.stringify(r));
    __test.routeRequest(location.origin + "/session-echo?throw", "GET", JSON.stringify({ RSC: "1" }));
    keep(5000, function () { return got.routes.length === 3; });
  } },
  { name: "result", run: function () {
    var r = got.routes[2] || { h: {} };
    nn.check(r.status === 200 && r.h.rsc === "1" && !r.h["x-lab-session"], "sent undecorated, at once: " + JSON.stringify(r));
  } },
];
