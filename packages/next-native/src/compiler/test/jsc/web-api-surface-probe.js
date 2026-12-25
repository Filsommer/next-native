// Web APIs the npm surface scan found missing natively, as one probe that runs
// unchanged in JavaScriptCore (web-api-surface.js) and in Chrome 157 (
// chrome-probe.mjs, which records chrome-probe.json: the test's oracle). Results are JSON-able logs.
(function (g) {
  var EVENTS = ["UIEvent", "MouseEvent", "PointerEvent", "WheelEvent", "DragEvent", "FocusEvent", "KeyboardEvent", "InputEvent", "CompositionEvent",
    "ErrorEvent", "PromiseRejectionEvent", "StorageEvent", "PageTransitionEvent", "SubmitEvent", "ToggleEvent", "AnimationEvent", "TransitionEvent",
    "ClipboardEvent", "ProgressEvent", "PopStateEvent", "HashChangeEvent"];
  var FIELDS = ["bubbles", "cancelable", "detail", "view", "screenX", "clientX", "x", "pageX", "offsetX", "button", "buttons", "ctrlKey", "relatedTarget",
    "movementX", "pointerId", "width", "height", "pressure", "tiltX", "twist", "pointerType", "isPrimary", "deltaX", "deltaMode", "dataTransfer", "key",
    "code", "location", "repeat", "isComposing", "charCode", "keyCode", "data", "inputType", "message", "filename", "lineno", "colno", "error", "reason",
    "oldValue", "newValue", "url", "storageArea", "persisted", "submitter", "oldState", "newState", "animationName", "elapsedTime", "pseudoElement",
    "propertyName", "clipboardData", "loaded", "lengthComputable", "state", "oldURL", "newURL"];
  var show = function (v) { return v === null ? null : v === undefined ? "undefined" : v === g ? "window" : typeof v === "object" ? "object" : v; };
  function events() {
    var out = {};
    EVENTS.forEach(function (name) {
      var C = g[name];
      if (typeof C !== "function") { out[name] = typeof C; return; }
      var init = name === "PromiseRejectionEvent" ? { promise: Promise.resolve(1) } : undefined;
      var e = new C("x", init);
      var row = { tag: Object.prototype.toString.call(e), event: e instanceof Event };
      FIELDS.forEach(function (f) { if (f in e) row[f] = show(e[f]); });
      try { new C(); row.noArgs = "constructed"; } catch (x) { row.noArgs = x.name; }
      out[name] = row;
    });
    var m = new MouseEvent("click", { clientX: 5, clientY: 6, ctrlKey: true, button: 2, buttons: 4, bubbles: true });
    out.mouseInit = [m.clientX, m.x, m.pageY, m.offsetX, m.button, m.buttons, m.bubbles, m.getModifierState("Control"), m.getModifierState("Shift"), m instanceof UIEvent];
    var p = new PointerEvent("pointerdown", { pointerId: 7, pointerType: "touch", isPrimary: true, pressure: 0.5, clientX: 3 });
    out.pointerInit = [p.pointerId, p.pointerType, p.isPrimary, p.pressure, p.clientX, p instanceof MouseEvent, p.getCoalescedEvents().length];
    var k = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", shiftKey: true });
    out.keyInit = [k.key, k.code, k.shiftKey, k.getModifierState("Shift"), KeyboardEvent.DOM_KEY_LOCATION_NUMPAD, WheelEvent.DOM_DELTA_LINE];
    var s = new StorageEvent("local-storage", { key: "k", newValue: "v" });
    var seen = [];
    var listener = function (ev) { seen.push(ev.type + ":" + ev.key + ":" + ev.newValue + ":" + (ev instanceof StorageEvent)); };
    g.addEventListener("local-storage", listener);
    g.dispatchEvent(s); // usehooks-ts' useLocalStorage
    g.removeEventListener("local-storage", listener);
    out.storageDispatch = seen;
    return out;
  }
  function windowMembers() {
    return {
      parent: g.parent === g, top: g.top === g, frames: g.frames === g, self: g.self === g, opener: g.opener, frameElement: g.frameElement,
      length: g.length, origin: g.origin === g.location.origin, onerror: g.onerror, onunhandledrejection: g.onunhandledrejection,
      idle: [typeof g.requestIdleCallback, typeof g.cancelIdleCallback],
      fileList: [typeof g.FileList, (function () { try { new FileList(); return "constructed"; } catch (x) { return x.name; } })()],
      xhr: [typeof g.XMLHttpRequest, XMLHttpRequest.DONE, new XMLHttpRequest().readyState, Object.prototype.toString.call(new XMLHttpRequest()),
        Object.prototype.toString.call(new XMLHttpRequest().upload), new XMLHttpRequest() instanceof EventTarget, "onreadystatechange" in XMLHttpRequest.prototype],
    };
  }
  function reportErrors() {
    var log = [];
    var listener = function (e) { log.push([e.type, e instanceof ErrorEvent, e.message, e.error && e.error.message, e.cancelable, e.isTrusted]); e.preventDefault(); };
    g.addEventListener("error", listener);
    g.onerror = function (message, source, line, col, error) { log.push(["onerror", message, typeof source, typeof line, error && error.message]); return false; };
    try { reportError(new TypeError("boom")); } catch (x) { log.push(["threw", String(x)]); }
    try { reportError("plain"); } catch (x) { log.push(["threw", String(x)]); }
    g.removeEventListener("error", listener);
    g.onerror = null;
    return log;
  }
  // `done(log)` once every request finished; `origin`: the test server (same origin as the page / NN_WEB_ORIGIN)
  function xhr(origin, done) {
    var results = {}, pending = 0;
    var finish = function () { if (--pending === 0) done(results); };
    var run = function (name, setup) {
      pending++;
      var x = new XMLHttpRequest(), log = [];
      var note = function (type) { return function (e) {
        var row = type + ":" + x.readyState;
        if (type === "progress") row += ":" + (e.lengthComputable ? (e.loaded === e.total ? "all" : "part") : e.loaded > 0 ? "some" : "none");
        // readystatechange 3 / progress fire per body chunk, and chunking depends on the network: each LOADING row once
        if (x.readyState === 3 ? log.indexOf(row) < 0 : log[log.length - 1] !== row) log.push(row);
      }; };
      x.onreadystatechange = note("rsc");
      ["loadstart", "progress", "load", "error", "abort", "timeout"].forEach(function (t) { x.addEventListener(t, note(t)); });
      x.addEventListener("loadend", function (e) {
        log.push("loadend:" + x.readyState);
        var r = { log: log, status: x.status, statusText: x.statusText };
        try { r.extra = setup.after ? setup.after(x) : null; } catch (err) { r.extra = "threw " + err.name; }
        results[name] = r;
        finish();
      });
      setup.start(x, log);
    };
    run("get", { start: function (x) { x.open("GET", origin + "/json"); x.send(); },
      after: function (x) { return [x.responseText, x.response === x.responseText, x.getResponseHeader("Content-Type"), /content-type: application\/json/.test(x.getAllResponseHeaders()),
        x.getAllResponseHeaders().indexOf("\r\n") > 0, x.responseURL === origin + "/json"]; } });
    run("redirect", { start: function (x) { x.open("GET", origin + "/redirect"); x.send(); }, after: function (x) { return [x.responseURL === origin + "/json", x.responseText]; } });
    run("notFound", { start: function (x) { x.open("GET", origin + "/status/404"); x.send(); }, after: function (x) { return x.responseText; } });
    run("post", { start: function (x) { x.open("post", origin + "/echo"); x.setRequestHeader("X-A", "1"); x.setRequestHeader("x-a", "2"); x.send("héllo"); },
      after: function (x) { var b = JSON.parse(x.responseText); return [b.method, b.body, b.headers["x-a"], b.headers["content-type"]]; } });
    run("json", { start: function (x) { x.open("GET", origin + "/json"); x.responseType = "json"; x.send(); },
      after: function (x) { var t; try { x.responseText; t = "readable"; } catch (e) { t = e.name; } return [x.response && x.response.s, t]; } });
    run("arraybuffer", { start: function (x) { x.open("GET", origin + "/bytes"); x.responseType = "arraybuffer"; x.send(); },
      after: function (x) { return [x.response instanceof ArrayBuffer, x.response.byteLength, new Uint8Array(x.response)[255]]; } });
    run("blob", { start: function (x) { x.open("GET", origin + "/text"); x.responseType = "blob"; x.send(); }, after: function (x) { return [x.response instanceof Blob, x.response.size, x.response.type]; } });
    run("abort", { start: function (x) { x.open("GET", origin + "/slow?ms=400"); x.send(); x.abort(); }, after: function (x) { return [x.readyState, x.status]; } });
    run("timeout", { start: function (x) { x.open("GET", origin + "/slow?ms=600"); x.timeout = 100; x.send(); } });
    run("networkError", { start: function (x) { x.open("GET", "http://127.0.0.1:9/nothing"); x.send(); } });
    run("upload", { start: function (x, log) {
      x.open("POST", origin + "/echo");
      ["loadstart", "progress", "load", "loadend"].forEach(function (t) { x.upload.addEventListener(t, function (e) { log.push("upload-" + t + ":" + e.loaded + "/" + e.total); }); });
      x.send("12345");
    } });
    run("stream", { start: function (x) { x.open("GET", origin + "/stream"); x.send(); }, after: function (x) { return x.responseText; } });
    run("states", { start: function (x) {
      var s = [];
      try { x.send(); } catch (e) { s.push(e.name); }
      try { x.setRequestHeader("a", "b"); } catch (e) { s.push(e.name); }
      x.open("GET", origin + "/json");
      try { x.withCredentials = true; s.push("credentials ok"); } catch (e) { s.push(e.name); }
      x.send();
      try { x.send(); } catch (e) { s.push(e.name); }
      x.__states = s;
    }, after: function (x) { return x.__states; } });
  }
  g.__wassProbe = { events: events, windowMembers: windowMembers, reportErrors: reportErrors, xhr: xhr };
})(globalThis);
