// Cookies across a redirect to another origin (review-2 medium: "cross-origin redirects keep cookies with credentials
// same-origin"). The page is http://127.0.0.1:<port> (NN_WEB_ORIGIN); http://localhost:<port> is the same server under
// another origin with its own cookies. Fetch (Chrome 157): credentials "same-origin" (the default) sends and keeps no
// cookie on a hop outside the page's origin; "include" does; Authorization is dropped on a hop to another origin.
var S = {};
var check = nn.check;
var other = location.origin.replace("127.0.0.1", "localhost");
function json(r) { return r.json(); }
globalThis.__scenario = [
  {
    name: "a cookie of the other origin",
    run() {
      fetch(other + "/set-cookie-x?name=nn-other", { credentials: "include" }).then(function () { S.set = true; }, function (e) { S.set = "failed " + e; });
    },
  },
  {
    name: "redirects to the other origin",
    run() {
      check(S.set === true, "the other origin's cookie was set: " + S.set);
      var to = function (path) { return "/redirect-to?to=" + encodeURIComponent(other + path); };
      fetch(to("/cookie")).then(json).then(function (j) { S.sameOrigin = j.cookie; }, function (e) { S.sameOrigin = "failed " + e; });
      fetch(to("/cookie"), { credentials: "include" }).then(json).then(function (j) { S.include = j.cookie; }, function (e) { S.include = "failed " + e; });
      fetch(to("/set-cookie-x?name=nn-kept")).then(function () { S.kept = true; }, function (e) { S.kept = "failed " + e; });
      fetch(to("/echo"), { headers: { authorization: "Bearer nn-secret" } }).then(json).then(function (j) { S.auth = j.headers.authorization || null; }, function (e) { S.auth = "failed " + e; });
      fetch("/redirect-to?to=" + encodeURIComponent("/echo"), { headers: { authorization: "Bearer nn-same" } }).then(json).then(function (j) { S.authSame = j.headers.authorization || null; }, function (e) { S.authSame = "failed " + e; });
    },
  },
  {
    name: "what the other origin got",
    run() {
      check(S.sameOrigin === null || (typeof S.sameOrigin === "string" && !/nn-other/.test(S.sameOrigin)), "credentials same-origin: no cookie on the other origin's hop (Chrome: null): " + S.sameOrigin);
      check(typeof S.include === "string" && /nn-other=1/.test(S.include), "credentials include: the other origin's cookie on its hop: " + S.include);
      check(S.auth === null, "Authorization dropped on the hop to another origin: " + S.auth);
      check(S.authSame === "Bearer nn-same", "Authorization kept on a same-origin redirect: " + S.authSame);
      fetch(other + "/cookie", { credentials: "include" }).then(json).then(function (j) { S.after = j.cookie; }, function (e) { S.after = "failed " + e; });
    },
  },
  {
    name: "nothing kept from the other origin's hop",
    run() {
      check(typeof S.after === "string" && /nn-other=1/.test(S.after) && !/nn-kept/.test(S.after), "a same-origin request's hop to the other origin kept no cookie: " + S.after);
    },
  },
];
