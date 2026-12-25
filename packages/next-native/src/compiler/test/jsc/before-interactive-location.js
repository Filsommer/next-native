// edge-blockers-8-12 (Edge blocker 9): a beforeInteractive script reads the page's URL through `document` as a browser
// script does (DataDome's tags.js: `ajaxListenerPath = [{url: document.location.host}]` in its constructor):
// `document.location` is the window's Location itself, `URL` / `documentURI` its href, `domain` its hostname. MAIN:
// document-lite had no `location`, so the script threw ("undefined is not an object") and DataDome never started.
var K = "[project]/app/counter.tsx";
var warned = [];
globalThis.__seen = null;
globalThis.__scenario = [
  { name: "a beforeInteractive script reads document.location / URL / domain", run: function () {
    __test.setHead(JSON.stringify({
      head: [{ tag: "script", attrs: { id: "dd-like", "data-nscript": "beforeInteractive" }, text:
        "var l = document.location; __seen = { same: l === location, host: l.host, href: l.href, url: document.URL," +
        " uri: document.documentURI, domain: document.domain, cookieHost: document.cookie.split('; ') && document.location.host };" }],
      body: [],
    }));
    var warn = console.warn;
    console.warn = function () { warned.push(Array.prototype.map.call(arguments, String).join(" ")); };
    try { __nnMountIsland(-70, K, "default", "{}", 8); } finally { console.warn = warn; }
    nn.check(warned.length === 0, "no script threw: " + JSON.stringify(warned));
    var s = __seen;
    nn.check(s && s.same === true, "document.location === location: " + JSON.stringify(s));
    nn.check(s && typeof s.host === "string" && s.host.length > 0 && s.host === location.host, "its host is the app server's: " + JSON.stringify(s));
    nn.check(s && s.href === location.href && s.url === location.href && s.uri === location.href, "URL / documentURI are its href: " + JSON.stringify(s));
    nn.check(s && s.domain === location.hostname, "domain is its hostname: " + JSON.stringify(s));
  } },
];
