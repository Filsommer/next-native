// Simulate a bot-protection SDK's challenge on a native client component's fetch, as DataDome's tags.js
// 5.13 shows it (displayResponsePage and its message handler, the same DOM calls in the same order): the fetch got 403
// with `x-dd-b`, the SDK holds it, builds a fixed box with the captcha iframe into <body> (insertAdjacentHTML; a <style>
// first, a viewport <meta> into <head>), waits for the iframe's `message` (trusted, from the captcha origin, JSON
// {eventType: "load" | "passed", cookie}), then removes the box (`querySelector('iframe[src^="…"]').parentNode`,
// `getElementById(…).parentNode.removeChild(…)`), writes the cookie, posts itself "dd_captcha_passed" and replays the
// request with the solved session (it reads `x-dd-b` only from a `constructor.name === "Headers"` object: release builds
// minified the class name, so tags.js never saw a challenge there either). Native (__webTest.bodyOps) gets the markup to show and its removal; the frame's
// message comes back through __webTest.bodyMessage. MAIN: insertAdjacentHTML threw, the SDK gave the caller the 403.
var K = "[project]/app/counter.tsx";
var bi = function (attrs, text) { attrs["data-nscript"] = "beforeInteractive"; return { tag: "script", attrs: attrs, text: text || "" }; };
var SDK = "(function () { var f = window.fetch, H = 'x-datadome-clientid'; window.__dd = { log: [] };" +
  "window.fetch = function (input, init) { init = Object.assign({}, init); var h = new Headers(init.headers); h.set(H, localStorage.getItem('ddSession') || 'fresh'); init.headers = h;" +
  "  var args = [input, init];" +
  "  return f.apply(window, args).then(function (r) { if (r.ok || !(r.headers.constructor.name === 'Headers' && r.headers.get('x-dd-b'))) return r;" +
  "    return r.clone().text().then(function (body) { var url = JSON.parse(body).url; return new Promise(function (resolve) {" +
  "      window.addEventListener('dd_replay_request', function replay(e) { window.removeEventListener('dd_replay_request', replay);" +
  "        args[1].headers.set(H, e.detail.cookie); window.fetch.apply(window, args).then(resolve); });" +
  "      show(url); }); }); }); };" +
  "function show(t) { var f = 7, v = 0, u, d = 'height:100vh;width:100%;position:fixed;top:0;left:0;z-index:2147483647;background-color:#ffffff;';" +
  "  function L(n) { try { if (n.isTrusted && /captcha-delivery\\.com$/.test(new URL(n.origin).hostname) && n.data) { var m = JSON.parse(n.data); __dd.log.push(m.eventType);" +
  "    if (m.eventType === 'load') { 0 < v && (document.getElementById('ddChallengeContainer' + f).style = d + 'opacity:1;'); v++; }" +
  "    else if (m.eventType === 'passed') { window.removeEventListener('message', L, false); setTimeout(function () {" +
  "      var n = document.querySelector('iframe[src^=\"' + t + '\"]'); n && (n = n.parentNode) && n.parentNode && n.parentNode.removeChild(n);" +
  "      n = document.getElementById('ddStyleCaptchaBody' + f); n && n.parentNode && n.parentNode.removeChild(n);" +
  "      document.cookie = m.cookie; localStorage.setItem('ddSession', /datadome=([^;]+)/.exec(m.cookie)[1]);" +
  "      null != (n = document.querySelector('head')) && null != u && n.removeChild(u);" +
  "      window.postMessage('dd_captcha_passed', window.origin);" +
  "      window.dispatchEvent(new CustomEvent('dd_replay_request', { detail: { cookie: /datadome=([^;]+)/.exec(m.cookie)[1] } })); }, 50); } } } catch (e) { __dd.log.push('error ' + e.message); } }" +
  "  window.addEventListener('message', L, false);" +
  "  var e = '<div id=\"ddChallengeContainer' + f + '\" style=\"' + d + '\"><iframe src=\"' + t + '&dm=js\" title=\"Verification system\" id=\"ddChallengeBody' + f + '\" width=\"100%\" height=\"100%\" sandbox=\"allow-scripts allow-same-origin allow-forms\" allow=\"accelerometer; gyroscope; magnetometer\" FRAMEBORDER=\"0\" border=\"0\" scrolling=\"yes\" style=\"height:100vh;\"></iframe></div>';" +
  "  document.body.insertAdjacentHTML('beforeend', '<style id=\"ddStyleCaptchaBody' + f + '\"> html, body { margin: 0 !important; } </style>'); document.body.insertAdjacentHTML('beforeend', e);" +
  "  (u = document.createElement('meta')).name = 'viewport'; u.content = 'width=device-width, initial-scale=1.0'; var head = document.querySelector('head'); null != head && head.appendChild(u);" +
  "  __dd.shown = true; }" +
  "window.addEventListener('message', function (e) { if (e.data === 'dd_captcha_passed') __dd.self = [e.origin === location.origin, e.isTrusted]; });" +
  "})();";
var got = {};
var keep = function (ms, done) { var t0 = Date.now(); (function k() { if (!done() && Date.now() - t0 < ms) setTimeout(k, 20); })(); };
var ops = function () { return __webTest.bodyOps().map(function (j) { return JSON.parse(j); }); };
var sent = [];
var FRAME = "https://geo.captcha-delivery.com";
var firstFetch;
globalThis.__scenario = [
  { name: "response headers before any global Headers lookup", run: function () {
    var show = __nnWeb.bodyMarkup, missing;
    try {
      __nnWeb.bodyMarkup = undefined;
      __nnDocument.body.insertAdjacentHTML("beforeend", '<div id="unsupported-host"></div>');
    } catch (e) { missing = e.name; }
    finally { __nnWeb.bodyMarkup = show; }
    nn.check(missing === "NotSupportedError" && !__nnDocument.getElementById("unsupported-host"), "no invisible overlay on an older shell");
    fetch("/echo").then(function (r) {
      firstFetch = [r.constructor.name, r.headers.constructor.name];
      return r.text();
    });
    keep(5000, function () { return firstFetch !== undefined; });
  } },
  { name: "a challenged fetch shows the SDK's box", run: function () {
    nn.check(JSON.stringify(firstFetch) === '["Response","Headers"]', "a first fetch exposes the web class names: " + JSON.stringify(firstFetch));
    __nnDocument.cookie = "datadome=; Max-Age=0; Path=/";
    __test.setHead(JSON.stringify({ head: [bi({ id: "sdk" }, SDK)], body: [] }));
    __nnMountIsland(-61, K, "default", "{}", 6);
    fetch("/dd-login", { method: "POST", body: "{}" }).then(function (r) { got.status = r.status; return r.json(); }).then(function (j) { got.body = j; }, function (e) { got.body = "err " + e; });
    keep(5000, function () { return __dd.shown; });
  } },
  { name: "native got the box's markup; the frame's load, then passed", run: function () {
    keep(300, function () { return false; });
    sent = sent.concat(ops());
    var adds = [].concat.apply([], sent.map(function (b) { return b.ops; })).filter(function (o) { return o.op === "add"; });
    nn.check(got.status === undefined, "the caller's fetch is held: " + got.status);
    nn.check(adds.length === 2 && /^<style id="ddStyleCaptchaBody7"/.test(adds[0].html) && adds[0].parent === 0, "the <style> first: " + JSON.stringify(adds[0]));
    nn.check(adds.length === 2 && /^<div id="ddChallengeContainer7" style="height:100vh;[^"]*position:fixed;/.test(adds[1].html)
      && adds[1].html.indexOf('<iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=lab&amp;cid=lab&amp;t=fe&amp;s=1&amp;dm=js"') > 0
      && /sandbox="allow-scripts allow-same-origin allow-forms"/.test(adds[1].html) && /data-nnk="\d+"/.test(adds[1].html), "then the box with its iframe: " + JSON.stringify(adds[1]));
    nn.check(sent.length > 0 && sent[sent.length - 1].shown === true, "shown: " + JSON.stringify(sent.map(function (b) { return b.shown; })));
    nn.check(__nnDocument.getElementById("ddChallengeContainer7") !== null && __nnDocument.querySelector("iframe#ddChallengeBody7") !== null
      && __nnDocument.querySelector("head > meta[name=viewport]") !== null, "the SDK finds its elements (and its <meta>)");
    // a message from another origin, or an untrusted one, is not the SDK's
    __webTest.bodyMessage(JSON.stringify({ s: JSON.stringify({ eventType: "passed", cookie: "datadome=evil" }) }), "https://evil.example");
    __webTest.bodyMessage(JSON.stringify({ s: JSON.stringify({ eventType: "load", responseType: "captcha" }) }), FRAME);
    __webTest.bodyMessage(JSON.stringify({ s: JSON.stringify({ eventType: "load", responseType: "captcha" }) }), FRAME);
    keep(300, function () { return false; });
  } },
  { name: "the second load restyles the box", run: function () {
    var b = ops(); sent = sent.concat(b);
    var attrs = [].concat.apply([], b.map(function (x) { return x.ops; })).filter(function (o) { return o.op === "attr"; });
    nn.check(attrs.length === 1 && attrs[0].name === "style" && /opacity:1;$/.test(attrs[0].value), "one style op on the container: " + JSON.stringify(attrs));
    nn.check(JSON.stringify(__dd.log) === '["load","load"]', "the SDK heard the two loads, not the other origin: " + JSON.stringify(__dd.log));
    __webTest.bodyMessage(JSON.stringify({ s: JSON.stringify({ eventType: "passed", responseType: "captcha", cookie: "datadome=solved42; Max-Age=31536000; Path=/; SameSite=Lax" }) }), FRAME);
    keep(5000, function () { return got.body !== undefined; });
  } },
  { name: "result", run: function () {
    var b = ops(); sent = sent.concat(b);
    var removes = [].concat.apply([], b.map(function (x) { return x.ops; })).filter(function (o) { return o.op === "remove"; });
    nn.check(removes.length === 2 && b[b.length - 1].shown === false, "native removes the box and the <style>, nothing left to show: " + JSON.stringify(b));
    nn.check(__nnDocument.getElementById("ddChallengeContainer7") === null && __nnDocument.querySelector("iframe") === null && __nnDocument.querySelector("head > meta[name=viewport]") === null, "gone from the document too");
    nn.check(got.status === 200 && got.body && got.body.ok === true && got.body.header === "solved42" && got.body.cookie === "solved42",
      "the caller gets the replay's answer, which carried the solved session as header and cookie: " + got.status + " " + JSON.stringify(got.body));
    nn.check(JSON.stringify(__dd.self) === "[true,true]", "window.postMessage reached this window from its origin: " + JSON.stringify(__dd.self));
    __nnDocument.cookie = "datadome=; Max-Age=0; Path=/";
  } },
];
