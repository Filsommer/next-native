// edge-datadome-native-fetch fix: the runtime's own requests (NNRouteStream / NNPrefetch / NNServerActions, here
// __test.routeRequest) go through a page script's window.fetch (NNPageFetch) and reach the server once, whatever the
// wrapper does with them: it passes on the URL without its fragment, adds a query parameter after it, retries on a
// 401, or calls through after native stopped waiting (2 s). Before (skeptic of 8e7a82832d): each such call was sent a
// second time from JS (a Server Action as a body-less POST), and on iOS the late call never settled.
var K = "[project]/app/counter.tsx";
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
var HOOK = "(function () { var l = window.fetch; window.__orig = l; window.__notes = []; window.__mode = 'strip';" +
  "window.fetch = function (input, init) { var url = typeof input === 'string' ? input : input.url;" +
  "  if (init && init.method === 'POST') init.headers['x-action-trace'] = 'from-wrapper';" +
  "  init = Object.assign({}, init); var h = new Headers(init.headers || (typeof input === 'object' ? input.headers : undefined));" +
  "  h.set('x-lab-session', 's1'); init.headers = h; var self = this;" +
  "  if (__mode === 'strip') return l.call(self, url.replace(/#.*/, ''), init);" +
  "  if (__mode === 'query') return l.call(self, url + (url.indexOf('?') < 0 ? '?' : '&') + 'ts=1', init);" +
  "  if (__mode === 'retry') return l.call(self, input, init).then(function (r) { __notes.push('first ' + r.status); if (r.status !== 401) return r;" +
  "    return l.call(self, input, init).then(function (r2) { __notes.push('retry ' + r2.status); return r2; }); });" +
  "  if (__mode === 'late') return new Promise(function (r) { setTimeout(r, 2300); }).then(function () { return l.call(self, input, init); })" +
  "    .then(function (r) { __notes.push('late ' + r.status); return r; }, function (e) { __notes.push('late rejected ' + e.name); throw e; });" +
  "  return l.call(self, input, init); };" +
  "})();";
var got = [];
globalThis.__routeAnswered = function (status, body) { var j = {}; try { j = JSON.parse(body); } catch (e) {} got.push({ status: status, h: j.headers || {}, method: j.method, ms: Date.now() - t0 }); };
var keep = function (ms, done) { var s = Date.now(); (function k() { if (!done() && Date.now() - s < ms) setTimeout(k, 20); })(); };
var t0 = 0, hits = {};
// a runtime request; `k` names the server's count, read 400 ms after native's answer (a second request from JS lands by then)
var send = function (k, method, headers, extra) {
  var n = got.length + 1;
  t0 = Date.now();
  __test.routeRequest(location.origin + "/page-hit?k=" + k + (extra || ""), method, JSON.stringify(headers));
  var counted = false;
  keep(8000, function () {
    if (got.length >= n && !counted && Date.now() - t0 > got[n - 1].ms + 400) {
      counted = true;
      __orig(location.origin + "/page-hits?k=" + k).then(function (r) { return r.json(); }).then(function (j) { hits[k] = j.n; });
    }
    return hits[k] !== undefined;
  });
};
var route = function (i) { return got[i] || { h: {} }; };
globalThis.__scenario = [
  { name: "the script runs; a wrapper passing on the URL without its fragment: a route GET", run: function () {
    __test.setHead(JSON.stringify({ head: [bi({ id: "hook" }, HOOK)], body: [] }));
    __nnMountIsland(-60, K, "default", "{}", 6);
    send("strip-get", "GET", { RSC: "1" });
  } },
  { name: "the same wrapper: a Server Action POST", run: function () {
    var r = route(0);
    nn.check(hits["strip-get"] === 1, "without the fragment: the route GET reached the server once: " + hits["strip-get"]);
    nn.check(r.status === 200 && r.h["x-lab-session"] === "s1" && r.h.rsc === "1" && !r.h["x-nn-page-request"], "decorated, without the runtime's mark: " + JSON.stringify(r.h));
    send("strip-post", "POST", { "Next-Action": "abc" });
  } },
  { name: "a wrapper adding a query parameter after the fragment", run: function () {
    var r = route(1);
    nn.check(hits["strip-post"] === 1, "the Server Action POST reached the server once: " + hits["strip-post"]);
    nn.check(r.h["x-action-trace"] === "from-wrapper" && !r.h["x-nn-page-request"], "action header record survives conversion: " + JSON.stringify(r.h));
    nn.check(r.status === 200 && r.method === "POST" && r.h["x-lab-session"] === "s1" && r.h["next-action"] === "abc", "decorated: " + JSON.stringify(r));
    __mode = "query";
    send("query", "GET", { RSC: "1" });
  } },
  { name: "a wrapper retrying on a 401", run: function () {
    var r = route(2);
    nn.check(hits.query === 1, "with a query parameter: once: " + hits.query);
    nn.check(r.status === 200 && r.h["x-lab-session"] === "s1", "decorated: " + JSON.stringify(r.h));
    __mode = "retry";
    send("retry", "GET", { RSC: "1" }, "&flaky");
  } },
  { name: "a wrapper calling through after native stopped waiting", run: function () {
    var r = route(3);
    nn.check(hits.retry === 1, "the retry is not sent again: once: " + hits.retry);
    nn.check(r.status === 401 && r.h["x-lab-session"] === "s1", "native's answer: " + r.status);
    nn.check(JSON.stringify(__notes) === '["first 401","retry 401"]', "the retry got the same answer's head: " + JSON.stringify(__notes));
    __notes.length = 0;
    __mode = "late";
    send("late", "GET", { RSC: "1" });
    keep(4000, function () { return __notes.length > 0; });
  } },
  { name: "result", run: function () {
    var r = route(4);
    nn.check(r.status === 200 && !r.h["x-lab-session"] && r.ms >= 1900 && r.ms < 3000, "sent as it was after 2 s: " + JSON.stringify(r));
    nn.check(hits.late === 1, "the late call is not sent: once: " + hits.late);
    nn.check(JSON.stringify(__notes) === '["late rejected TypeError"]', "the late call fails (it settles): " + JSON.stringify(__notes));
  } },
];
