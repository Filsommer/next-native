// MessageChannel, EventSource and WebSocket (src/runtime/web/message-channel.js, event-source.js, websocket.js) in
// JavaScriptCore with the real natives (NNWebFetch, NNWebSockets) against web-server.mjs (SSE routes) and
// realtime-server.mjs (its WebSocket upgrade). The expected logs are Chrome 157's on the same servers
//. Each step's async results are checked in the next one.
var S = {};
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var WS = NN_WEB_ORIGIN_WS();
function NN_WEB_ORIGIN_WS() { return location.origin.replace(/^http/, "ws"); }
/** Logs a socket's events as "type readyState [details]". */
function watch(ws, log) {
  ["open", "message", "error", "close"].forEach(function (type) {
    ws.addEventListener(type, function (e) {
      var d = type === "message" ? (typeof e.data === "string" ? e.data : e.data instanceof ArrayBuffer ? "ab" + e.data.byteLength + ":" + Array.from(new Uint8Array(e.data)).join(",") : "blob" + e.data.size)
        : type === "close" ? e.code + " " + JSON.stringify(e.reason) + " " + e.wasClean : "";
      log.push((type + " " + ws.readyState + " " + d).trim());
    });
  });
}

globalThis.__scenario = [
  {
    name: "globals load lazily",
    run() {
      var lazy = ["MessageChannel", "MessagePort", "MessageEvent", "EventSource", "WebSocket", "CloseEvent"].filter(function (n) {
        return typeof Object.getOwnPropertyDescriptor(globalThis, n).get === "function";
      });
      if (globalThis.__nnWeb) same(lazy.length, 6, "the realtime globals are lazy getters until first use");
      check(typeof WebSocket === "function" && WebSocket.OPEN === 1 && WebSocket.prototype.CLOSED === 3, "WebSocket constants");
      check(EventSource.CLOSED === 2 && typeof MessageChannel === "function", "EventSource / MessageChannel");
    },
  },
  {
    name: "MessageChannel",
    run() {
      var log = S.mc = [];
      var c = new MessageChannel();
      c.port2.addEventListener("message", function (e) { log.push("listener " + JSON.stringify(e.data)); });
      c.port1.postMessage({ a: 1 });
      var buffer = new ArrayBuffer(8);
      c.port1.postMessage(buffer, [buffer]);
      S.detached = buffer.byteLength;
      // queued until start(), which runs after the last delivery below (the moved port's message): an event, not a 20 ms
      // timer, which a starved host fires before those tasks run (merge-check-flakes)
      var started = function () { log.push("start"); c.port2.start(); };
      var d = new MessageChannel();
      d.port2.onmessage = function (e) {
        log.push("onmessage " + (e.data instanceof Date) + " " + e.ports.length + " " + (e.source === null) + " " + JSON.stringify(e.origin));
        if (e.ports[0]) { e.ports[0].onmessage = function (m) { log.push("moved port got " + m.data); setTimeout(started, 0); }; }
      };
      var e = new MessageChannel();
      d.port1.postMessage(new Date(0), [e.port1]);
      e.port2.postMessage("via a transferred port");
      try { d.port1.postMessage(function () {}); } catch (err) { log.push("clone " + err.name); }
      try { d.port1.postMessage(1, [d.port1]); } catch (err) { log.push("self " + err.name); }
      var f = new MessageChannel();
      f.port2.onmessage = function () { log.push("closed port delivered"); };
      f.port2.close();
      f.port1.postMessage("dropped");
      log.push("sync end");
    },
  },
  {
    name: "MessageChannel: results",
    run() {
      check(S.detached === 0, "a transferred ArrayBuffer is detached");
      same(S.mc, ["clone DataCloneError", "self DataCloneError", "sync end", "onmessage true 1 true \"\"", "moved port got via a transferred port", "start", "listener {\"a\":1}", "listener {}"],
        "delivery as tasks, start(), onmessage, transferred ports");
    },
  },
  {
    name: "EventSource: stream, reconnect with Last-Event-ID, 204",
    run() {
      var log = S.es = [];
      var es = new EventSource("/sse?k=a");
      S.esObject = es;
      log.push("ctor " + es.readyState + " " + es.url.replace(location.origin, ""));
      var t0 = Date.now();
      es.onopen = function () { log.push("open " + es.readyState); };
      es.onmessage = function (e) { log.push("message " + JSON.stringify(e.data) + " id=" + e.lastEventId + " origin=" + (e.origin === location.origin)); };
      es.addEventListener("tick", function (e) { log.push("tick " + JSON.stringify(e.data) + " id=" + e.lastEventId); });
      es.onerror = function () { log.push("error " + es.readyState); if (S.reconnectAt === undefined) S.reconnectAt = Date.now(); };
      es.addEventListener("open", function () { if (S.reconnectAt !== undefined && S.reopenAt === undefined) S.reopenAt = Date.now(); });
      var split = S.split = [];
      var s = new EventSource("/sse-split");
      s.onmessage = function (e) { split.push("message " + JSON.stringify(e.data)); };
      s.addEventListener("x", function (e) { split.push("x " + e.data); s.close(); });
      var fails = S.fails = [];
      ["/sse-type", "/sse-404"].forEach(function (u) {
        var f = new EventSource(u);
        f.onopen = function () { fails.push(u + " open"); };
        f.onerror = function () { fails.push(u + " error " + f.readyState); };
      });
      var headers = new EventSource("/sse-headers");
      headers.onmessage = function (e) { S.headers = JSON.parse(e.data); headers.close(); };
      var keep = function () { if (S.es.length < 12 && Date.now() - t0 < 900) setTimeout(keep, 20); };
      keep();
    },
  },
  {
    name: "EventSource: results",
    run() {
      same(S.es, ["ctor 0 /sse?k=a", "open 1", "message \"one\" id=1 origin=true", "tick \"two\\nlines\" id=2", "message \"three\" id=3 origin=true", "message \"\" id=3 origin=true",
        "error 0", "open 1", "message \"resumed after 3\" id=3 origin=true", "error 0", "error 2"], "events, fields, line ends, reconnect, Last-Event-ID, 204");
      check(S.reopenAt - S.reconnectAt >= 95 && S.reopenAt - S.reconnectAt < 600, "reconnects after the retry delay (100 ms): " + (S.reopenAt - S.reconnectAt));
      check(S.esObject.readyState === 2, "CLOSED after the 204");
      same(S.split, ["message \"a\\né\"", "x b"], "CRLF and a UTF-8 sequence across chunks");
      same(S.fails.sort(), ["/sse-404 error 2", "/sse-type error 2"], "a wrong type or status fails without a retry");
      same(S.headers && S.headers.accept, "text/event-stream", "Accept: text/event-stream");
    },
  },
  {
    name: "WebSocket: constructor and close() argument errors",
    run() {
      var errors = [];
      [["ftp://x/"], [WS + "/#x"], [WS + "/", ["a", "a"]], [WS + "/", "a b"]].forEach(function (args) {
        try { new WebSocket(args[0], args[1]); errors.push("no error"); } catch (e) { errors.push(e.name); }
      });
      same(errors, ["SyntaxError", "SyntaxError", "SyntaxError", "SyntaxError"], "invalid URLs and subprotocols");
      var ws = new WebSocket(location.origin + "/echo");
      check(ws.url === WS + "/echo", "http: becomes ws:");
      try { ws.send("x"); } catch (e) { errors.push(e.name); }
      try { ws.close(1001); } catch (e) { errors.push(e.name); }
      try { ws.close(1000, "x".repeat(124)); } catch (e) { errors.push(e.name); }
      same(errors.slice(4), ["InvalidStateError", "InvalidAccessError", "SyntaxError"], "send while CONNECTING, close codes, a long reason");
      var log = S.abort = [];
      watch(ws, log);
      ws.close(); // while CONNECTING: error + close 1006
      log.push("closing " + ws.readyState);
    },
  },
  {
    name: "WebSocket: echo, binary types, ping, cookies, server close",
    run() {
      same(S.abort, ["closing 2", "error 3", "close 3 1006 \"\" false"], "close() while CONNECTING");
      var log = S.ws = [];
      var ws = new WebSocket(WS + "/echo", ["chat", "superchat"]);
      watch(ws, log);
      ws.binaryType = "arraybuffer";
      ws.onopen = function () {
        log.push("protocol " + ws.protocol + " extensions " + JSON.stringify(ws.extensions));
        ws.send("héllo");
        log.push("buffered " + ws.bufferedAmount);
        ws.send(new Uint8Array([1, 2, 3, 250]));
        ws.send(new Uint16Array([1, 2]).subarray(1));
        ws.send(new Blob(["blob!"]));
        ws.send("fragmented");
        ws.send("binary:3");
        ws.send("origin");
        // Request the ping last so its automatic pong cannot race the three data echoes.
        ws.send("ping");
      };
      var n = 0;
      ws.addEventListener("message", function () {
        if (++n === 8) { ws.binaryType = "blob"; ws.send("binary:300"); }
        if (n === 9) { ws.send("big:70000"); }
        if (n === 10) ws.send("close:4001:bye");
      });
      ws.addEventListener("close", function () { S.wsDone = true; });
      var keep = function () { if (!S.wsDone) setTimeout(keep, 20); };
      keep();
    },
  },
  {
    name: "WebSocket: echo results",
    run() {
      var log = S.ws.map(function (l) { return l.replace(/^message 1 x{70000}$/, "message 1 x*70000"); });
      same(log, ["open 1", "protocol chat extensions \"\"", "buffered 6", "message 1 héllo", "message 1 ab4:1,2,3,250", "message 1 ab2:2,0",
        "message 1 ab5:98,108,111,98,33", "message 1 fragmented", "message 1 ab3:0,1,2", "message 1 origin:" + location.origin, "message 1 pong:p1",
        "message 1 blob300", "message 1 x*70000", "close 3 4001 \"bye\" true"], "echo, binaryType, fragments, ping/pong, Origin, server close");
    },
  },
  {
    name: "WebSocket: client close, no-code close, drop, invalid UTF-8, 404, closed sends",
    run() {
      var logs = S.closes = {};
      function socket(name, path, onopen) {
        var ws = new WebSocket(WS + path);
        var log = logs[name] = [];
        watch(ws, log);
        ws.addEventListener("open", function () { onopen(ws, log); });
        return ws;
      }
      socket("client", "/echo", function (ws, log) { ws.close(4000, "done"); log.push("after close " + ws.readyState); ws.send("late"); log.push("buffered " + ws.bufferedAmount); });
      socket("nocode", "/echo", function (ws) { ws.close(); });
      socket("server-nocode", "/echo", function (ws) { ws.send("close-nocode"); });
      socket("drop", "/echo", function (ws) { ws.send("drop"); });
      socket("utf8", "/echo", function (ws) { ws.send("invalid-utf8"); });
      socket("rsv", "/echo", function (ws) { ws.send("bad-frame"); });
      socket("reject", "/reject", function () {});
      socket("accept", "/bad-accept", function () {});
      var t0 = Date.now();
      var keep = function () { if (Object.keys(logs).some(function (k) { return !/^close/.test(logs[k][logs[k].length - 1] || ""); }) && Date.now() - t0 < 900) setTimeout(keep, 20); };
      keep();
    },
  },
  {
    name: "WebSocket: close results",
    run() {
      var l = S.closes;
      same(l.client, ["open 1", "after close 2", "buffered 4", "close 3 4000 \"done\" true"], "close(4000, reason): the echoed code, send after close counts");
      same(l.nocode, ["open 1", "close 3 1005 \"\" true"], "close() without a code: 1005");
      same(l["server-nocode"], ["open 1", "close 3 1005 \"\" true"], "a server close without a code: 1005");
      same(l.drop, ["open 1", "close 3 1006 \"\" false"], "a dropped connection: 1006, not clean, no error event");
      same(l.utf8, ["open 1", "error 3", "close 3 1006 \"\" false"], "invalid UTF-8 fails the connection");
      same(l.rsv, ["open 1", "error 3", "close 3 1006 \"\" false"], "a reserved bit fails the connection");
      same(l.reject, ["error 3", "close 3 1006 \"\" false"], "a 404 handshake");
      same(l.accept, ["error 3", "close 3 1006 \"\" false"], "a wrong Sec-WebSocket-Accept");
    },
  },
  {
    name: "WebSocket: server close codes, a reason that is not UTF-8, send / close after the server ended, a raw query",
    run() {
      var logs = S.codes = {};
      function socket(name, path, onopen, onmessage) {
        var ws = new WebSocket(WS + path);
        var log = logs[name] = [];
        watch(ws, log);
        ws.addEventListener("open", function () { onopen(ws); });
        if (onmessage) ws.addEventListener("message", function () { onmessage(ws, log); });
      }
      // Chrome 157 takes every code a server sends but 1005, 1006 and 1015 (error + 1006), and a UTF-8 reason only
      [999, 1004, 1012, 1014, 2999, 5000, 1005, 1006, 1015].forEach(function (code) {
        socket("code " + code, "/echo", function (ws) { ws.send("close:" + code + ":r" + code); });
      });
      socket("bad reason", "/echo", function (ws) { ws.send("close-bad-reason"); });
      // a handler answering the server's last message after the connection ended: send and close return (Chrome)
      ["close", "drop"].forEach(function (end) {
        socket("last then " + end, "/echo", function (ws) { ws.send("last-then-" + end); }, function (ws, log) {
          var t = Date.now(); while (Date.now() - t < 20) {} // the handler's work: the end arrives meanwhile
          try { ws.send("ack"); ws.close(1000); log.push("returned " + ws.readyState); } catch (e) { log.push("threw " + e); }
        });
      });
      socket("raw query", "/echo?q={}|^`", function (ws) { ws.close(1000); });
      var t0 = Date.now();
      var keep = function () { if (Object.keys(logs).some(function (k) { return !/^close/.test(logs[k][logs[k].length - 1] || ""); }) && Date.now() - t0 < 900) setTimeout(keep, 20); };
      keep();
    },
  },
  {
    name: "WebSocket: close code results",
    run() {
      var l = S.codes;
      [999, 1004, 1012, 1014, 2999, 5000].forEach(function (code) { same(l["code " + code], ["open 1", "close 3 " + code + " \"r" + code + "\" true"], "server close " + code); });
      [1005, 1006, 1015].forEach(function (code) { same(l["code " + code], ["open 1", "error 3", "close 3 1006 \"\" false"], "server close " + code + " fails"); });
      same(l["bad reason"], ["open 1", "error 3", "close 3 1006 \"\" false"], "a close reason that is not UTF-8 fails");
      same(l["last then close"], ["open 1", "message 1 last", "returned 2", "close 3 1000 \"\" true"], "send / close after the server's close frame");
      same(l["last then drop"], ["open 1", "message 1 last", "returned 2", "close 3 1006 \"\" false"], "send / close after a drop");
      same(l["raw query"], ["open 1", "close 3 1000 \"\" true"], "{ } | ^ and a backtick in the query");
    },
  },
  {
    name: "cookies: fetch's jar on the handshake and the EventSource request, a handshake's Set-Cookie kept",
    run() {
      var log = S.cookies = {};
      fetch("/set-cookie").then(function () {
        var ws = new WebSocket(WS + "/echo?set-cookie=w1");
        ws.onopen = function () { ws.send("cookie"); };
        ws.onmessage = function (e) {
          log.ws = e.data;
          ws.close();
          fetch("/cookie").then(function (r) { return r.json(); }).then(function (j) { log.fetch = j.cookie; });
        };
        var es = new EventSource("/sse-headers");
        es.onmessage = function (e) { log.es = JSON.parse(e.data).cookie; es.close(); };
      });
      var t0 = Date.now();
      var keep = function () { if (!(log.fetch && log.es) && Date.now() - t0 < 900) setTimeout(keep, 20); };
      keep();
    },
  },
  {
    name: "cookies: results",
    run() {
      var has = function (s, c) { return String(s).split("; ").indexOf(c) >= 0; };
      check(has(String(S.cookies.ws).replace(/^cookie:/, ""), "nn-a=1"), "the handshake sends the jar's cookies: " + S.cookies.ws);
      check(has(S.cookies.es, "nn-a=1") && has(S.cookies.es, "nn-b=2"), "the EventSource request sends them: " + S.cookies.es);
      check(has(S.cookies.fetch, "nn-ws=w1"), "a cookie the handshake set reaches fetch: " + S.cookies.fetch);
    },
  },
];
