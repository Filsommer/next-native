// The web APIs (src/runtime/web) in JavaScriptCore with the real natives (ios/Runtime/JS/Web) and a fake platform
// (__webTest, web-platform.swift). Fetch runs against web-server.mjs at NN_WEB_ORIGIN. Async results are checked in the
// step after the one that started them: the harness drains timers, requests and frames between steps.
var S = {};
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var rejects = function (promise, key) { promise.then(function (v) { S[key] = { value: v }; }, function (e) { S[key] = { error: e }; }); };
var resolves = function (promise, key) { promise.then(function (v) { S[key] = v; }, function (e) { S[key] = { failed: String(e) }; }); };
var ENV = { width: 402, height: 778, dark: false, canHover: false, reduceMotion: false, contrastMore: false, scale: 3, screenWidth: 402, screenHeight: 874, gamut: "p3" };
var env = function (changes) { return JSON.stringify(Object.assign({}, ENV, changes)); };

globalThis.__scenario = [
  {
    name: "globals",
    run() {
      var unloaded = ["URL", "fetch", "TextEncoder", "structuredClone", "crypto", "localStorage", "ReadableStream", "matchMedia", "Blob"]
        .filter(function (n) { return typeof Object.getOwnPropertyDescriptor(globalThis, n).get === "function"; });
      check(unloaded.length === 9, "API modules evaluate on first use (still unloaded: " + unloaded.join() + ")");
      check(window === globalThis && self === globalThis && window.window === window, "window and self are the global object");
      check(window instanceof Window && self instanceof Window, "the current window implements Window");
      check(globalThis.__nnDocument.defaultView instanceof Window, "the document's default view implements Window");
      check(Window.prototype instanceof EventTarget && !(new EventTarget() instanceof Window), "Window extends EventTarget");
      check(!(window instanceof class Child extends Window {}) && !({} instanceof Window), "Window checks distinguish other objects and subclasses");
      var ctorError;
      try { new Window(); } catch (e) { ctorError = e; }
      check(ctorError instanceof TypeError, "Window cannot be constructed by script");
      ["requestAnimationFrame", "cancelAnimationFrame"].forEach(function (name) {
        var desc = Object.getOwnPropertyDescriptor(Window.prototype, name);
        check(typeof ((desc && desc.value) || window[name]) === "function", "animation API lookup via Window.prototype and window: " + name);
      });
      // (dev bundles: the DOM trap's accessor, which throws once islands run; dev/dom-trap.js)
      var doc = Object.getOwnPropertyDescriptor(globalThis, "document");
      check(!doc || (typeof doc.get === "function" && !("value" in doc)), "web APIs define no document");
      ["fetch", "Headers", "Request", "Response", "AbortController", "AbortSignal", "URL", "URLSearchParams", "TextEncoder", "TextDecoder",
        "atob", "btoa", "structuredClone", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "setInterval", "clearInterval",
        "crypto", "localStorage", "sessionStorage", "matchMedia", "navigator", "location", "history", "EventTarget", "Event",
        "CustomEvent", "DOMException", "ReadableStream", "Blob", "performance"].forEach(function (n) {
        check(globalThis[n] !== undefined, n + " is defined");
      });
      check(!Object.keys(globalThis).includes("fetch"), "API globals are not enumerable");
      same(__webTest.calls(), ["observe route"], "only the route observer starts eagerly");
    },
  },
  {
    name: "EventTarget, Event, CustomEvent, DOMException",
    run() {
      var t = new EventTarget(), log = [];
      var listener = function (e) { log.push("a:" + e.detail); };
      t.addEventListener("x", listener);
      t.addEventListener("x", listener); // duplicate ignored
      t.addEventListener("x", { handleEvent: function (e) { log.push("obj"); e.stopImmediatePropagation(); } });
      t.addEventListener("x", function () { log.push("never"); });
      t.addEventListener("y", function () { log.push("once"); }, { once: true });
      var c = new AbortController();
      t.addEventListener("y", function () { log.push("signal"); }, { signal: c.signal });
      t.dispatchEvent(new CustomEvent("x", { detail: 7 }));
      t.dispatchEvent(new Event("y"));
      c.abort();
      t.dispatchEvent(new Event("y"));
      same(log, ["a:7", "obj", "once", "signal"], "listener order, handleEvent, stopImmediatePropagation, once, signal");
      var e = new Event("z", { cancelable: true });
      t.addEventListener("z", function (ev) { ev.preventDefault(); check(ev.target === t && ev.currentTarget === t && ev.eventPhase === 2, "target phase"); });
      check(t.dispatchEvent(e) === false && e.defaultPrevented, "preventDefault on a cancelable event");
      var passive = new Event("p", { cancelable: true });
      t.addEventListener("p", function (ev) { ev.preventDefault(); }, { passive: true });
      check(t.dispatchEvent(passive) === true, "passive listeners cannot cancel");
      var fired = 0;
      window.onx = function () { fired++; };
      window.addEventListener("x", function () { fired++; });
      window.dispatchEvent(new Event("x"));
      check(fired === 2, "window: addEventListener + on<event> handler");
      var d = new DOMException("nope", "AbortError");
      check(d instanceof Error && d.name === "AbortError" && d.code === 20 && d.message === "nope", "DOMException name/code/message");
      check(Object.prototype.toString.call(new URLSearchParams()) === "[object URLSearchParams]", "toStringTag");
    },
  },
  {
    name: "AbortController, AbortSignal.timeout/any",
    run() {
      var c = new AbortController(), reasons = [];
      c.signal.onabort = function () { reasons.push("onabort"); };
      c.signal.addEventListener("abort", function () { reasons.push(c.signal.reason.name); });
      c.abort();
      c.abort();
      same(reasons, ["AbortError", "onabort"], "abort fires once with an AbortError reason");
      try { c.signal.throwIfAborted(); check(false, "throwIfAborted throws"); } catch (e) { check(e.name === "AbortError", "throwIfAborted throws the reason"); }
      check(AbortSignal.abort("why").reason === "why", "AbortSignal.abort(reason)");
      var a = new AbortController();
      var any = AbortSignal.any([a.signal, new AbortController().signal]);
      a.abort("first");
      check(any.aborted && any.reason === "first", "AbortSignal.any follows its inputs");
      S.timeout = AbortSignal.timeout(20);
      try { new AbortSignal(); check(false, "AbortSignal is not constructible"); } catch (e) { check(e instanceof TypeError, "AbortSignal is not constructible"); }
    },
  },
  {
    name: "AbortSignal.timeout fired",
    run() { check(S.timeout.aborted && S.timeout.reason.name === "TimeoutError", "timeout aborts with a TimeoutError"); },
  },
  {
    name: "TextEncoder / TextDecoder (native UTF-8)",
    run() {
      var enc = new TextEncoder(), dec = new TextDecoder();
      var s = "aé€😀";
      var bytes = enc.encode(s);
      same(Array.from(bytes), [97, 195, 169, 226, 130, 172, 240, 159, 152, 128], "encode");
      check(dec.decode(bytes) === s, "decode round trip");
      check(enc.encode("\ud800").join() === "239,191,189", "lone surrogate encodes as U+FFFD");
      check(dec.decode(new Uint8Array([0x61, 0xff, 0x62, 0xe2, 0x82])) === "a�b�", "invalid bytes become U+FFFD");
      try { new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([0xc3])); check(false, "fatal throws"); } catch (e) { check(e instanceof TypeError, "fatal decoder throws a TypeError"); }
      // expected values: Node's TextDecoder (WHATWG Encoding: one U+FFFD per maximal subpart)
      [[[240, 128, 128], 3], [[237, 160, 128], 3], [[192, 175], 2], [[224, 128, 175], 3], [[244, 144, 128, 128], 4], [[248, 136, 128, 128, 128], 5],
        [[97, 241, 128, 128, 225, 128, 194, 98], "a\ufffd\ufffd\ufffdb"], [[254, 255], 2]].forEach(function (c) {
        var want = typeof c[1] === "number" ? "\ufffd".repeat(c[1]) : c[1];
        check(dec.decode(new Uint8Array(c[0])) === want, "replacement for " + c[0]);
        try { new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(c[0])); check(false, "fatal " + c[0]); } catch (e) { check(e instanceof TypeError, "fatal rejects " + c[0]); }
      });
      check(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([0xef, 0xbf, 0xbd])) === "\ufffd", "a literal U+FFFD is valid");
      check(dec.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])) === "A", "BOM stripped");
      check(new TextDecoder("utf8", { ignoreBOM: true }).decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])) === "﻿A", "ignoreBOM keeps it");
      var big = new Uint8Array([0, 0, 0x68, 0x69, 0, 0]);
      check(dec.decode(big.subarray(2, 4)) === "hi" && dec.decode(new DataView(big.buffer, 2, 2)) === "hi", "views decode their own range");
      var streaming = new TextDecoder(), parts = [new Uint8Array([0xe2, 0x82]), new Uint8Array([0xac, 0xf0, 0x9f]), new Uint8Array([0x98, 0x80])];
      check(parts.map(function (p) { return streaming.decode(p, { stream: true }); }).join("") + streaming.decode() === "€😀", "stream: true keeps split code points");
      var into = new Uint8Array(4);
      same(enc.encodeInto("a€b", into), { read: 2, written: 4 }, "encodeInto stops at whole code points");
      try { new TextDecoder("latin1"); check(false, "unknown label"); } catch (e) { check(e instanceof RangeError, "unsupported labels throw RangeError"); }
      check(btoa("hello\xff") === "aGVsbG//", "btoa");
      check(atob(" aGVs bG//\n") === "hello\xff" && atob("YQ") === "a", "atob forgiving-base64");
      try { atob("a"); check(false, "atob invalid"); } catch (e) { check(e.name === "InvalidCharacterError", "atob rejects bad input"); }
      try { btoa("€"); check(false, "btoa non-latin1"); } catch (e) { check(e.name === "InvalidCharacterError", "btoa rejects non-Latin1"); }
    },
  },
  {
    name: "CSS.escape (CSSOM's serialize an identifier) and CSS.supports",
    run() {
      var e = CSS.escape;
      same([e("a b"), e("1a"), e("-1a"), e("-"), e("--x"), e("\0"), e("a\u0001"), e("#id.c:h"), e("é_-9"), e('x"y')],
        ["a\\ b", "\\31 a", "-\\31 a", "\\-", "--x", "\uFFFD", "a\\1 ", "\\#id\\.c\\:h", "é_-9", 'x\\"y'], "escape");
      check(CSS.supports("display", "grid") === false, "supports answers false (no CSS engine in the islands)");
    },
  },
  {
    name: "structuredClone",
    run() {
      var o = { d: new Date(5), r: /x/gi, m: new Map([[1, { a: 1 }]]), s: new Set([1, 2]), u: new Uint16Array([1, 2]), b: 10n, e: new RangeError("bad"), n: [1, , 3] };
      o.self = o;
      var c = structuredClone(o);
      check(c !== o && c.self === c, "cycles");
      check(c.d instanceof Date && c.d.getTime() === 5 && c.r.flags === "gi" && c.m.get(1).a === 1 && c.s.has(2), "Date, RegExp, Map, Set");
      check(c.u instanceof Uint16Array && c.u[1] === 2 && c.u.buffer !== o.u.buffer && c.b === 10n, "typed arrays, BigInt");
      check(c.e instanceof RangeError && c.e.message === "bad" && !(1 in c.n) && c.n.length === 3, "errors, holes");
      try { structuredClone({ f: function () {} }); check(false, "functions"); } catch (e) { check(e.name === "DataCloneError", "functions throw DataCloneError"); }
      var buf = new ArrayBuffer(8);
      var moved = structuredClone(buf, { transfer: [buf] });
      check(moved.byteLength === 8 && (buf.byteLength === 0 || typeof buf.transfer !== "function"), "transfer detaches where JSC supports it");
    },
  },
  {
    name: "crypto",
    run() {
      var a = crypto.getRandomValues(new Uint8Array(32)), b = crypto.getRandomValues(new Uint32Array(8));
      check(a.some(function (x) { return x !== 0; }) && b.some(function (x) { return x !== 0; }), "getRandomValues fills integer arrays");
      var view = new Uint8Array(16);
      crypto.getRandomValues(view.subarray(8));
      check(view.slice(0, 8).every(function (x) { return x === 0; }), "only the view's range is written");
      try { crypto.getRandomValues(new Float32Array(2)); check(false, "floats"); } catch (e) { check(e.name === "TypeMismatchError", "float arrays: TypeMismatchError"); }
      try { crypto.getRandomValues(new Uint8Array(65537)); check(false, "quota"); } catch (e) { check(e.name === "QuotaExceededError", "> 65536 bytes: QuotaExceededError"); }
      check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(crypto.randomUUID()), "randomUUID is a v4 UUID");
      resolves(crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc")), "sha256");
      resolves(crypto.subtle.digest({ name: "SHA-1" }, new Uint8Array(0)), "sha1");
    },
  },
  {
    name: "crypto.subtle.digest",
    run() {
      var hex = function (buf) { return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, "0"); }).join(""); };
      check(hex(S.sha256) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "SHA-256('abc')");
      check(hex(S.sha1) === "da39a3ee5e6b4b0d3255bfef95601890afd80709", "SHA-1('')");
    },
  },
  {
    name: "localStorage / sessionStorage",
    run() {
      localStorage.clear();
      localStorage.setItem("a", 1);
      localStorage.b = "two";
      localStorage["c d"] = "3";
      check(localStorage.getItem("a") === "1" && localStorage.b === "two" && localStorage.length === 3, "setItem, named properties, length");
      check(localStorage.getItem("missing") === null && localStorage.missing === undefined, "missing keys");
      same(Object.keys(localStorage).sort(), ["a", "b", "c d"], "Object.keys");
      check("a" in localStorage && localStorage.hasOwnProperty("b"), "in / hasOwnProperty");
      delete localStorage.b;
      localStorage.removeItem("c d");
      check(localStorage.length === 1 && localStorage.key(0) === "a" && localStorage.key(5) === null, "remove, key()");
      try { localStorage.setItem("big", "x".repeat(5 * 1024 * 1024)); check(false, "quota"); } catch (e) { check(e.name === "QuotaExceededError", "5 MB quota"); }
      sessionStorage.setItem("s", "1");
      check(sessionStorage.getItem("s") === "1" && localStorage.getItem("s") === null, "sessionStorage is separate");
      check(localStorage instanceof Storage, "instanceof Storage");
    },
  },
  {
    name: "matchMedia, innerWidth, resize",
    run() {
      var m = function (q) { return matchMedia(q).matches; };
      var expect = {
        "(prefers-color-scheme: dark)": false, "(prefers-color-scheme: light)": true, "(min-width: 400px)": true, "(max-width: 399px)": false,
        "(width >= 40rem)": false, "(400px <= width <= 500px)": true, "(width < 403px)": true, "screen and (orientation: portrait)": true,
        "print": false, "not print": true, "only screen": true, "(hover: none)": true, "(hover: hover)": false, "(pointer: coarse)": true,
        "(display-mode: standalone)": true, "(min-resolution: 2dppx)": true, "(-webkit-min-device-pixel-ratio: 3)": true,
        "(prefers-reduced-motion: reduce)": false, "(prefers-reduced-motion)": false, "(prefers-contrast: more)": false,
        "(min-width: 300px), print": true, "(unknown: 1)": false, "garbage(": false, "": true,
        "(min-aspect-ratio: 1/2)": true, "not (hover)": true, "(color) and (min-height: 700px)": true, "(width > 500px) or (height > 500px)": true,
        // twin-parity-code-read: a P3 screen covers srgb (iOS's env gamut; Android's below); the features native's <source media> knows
        "(color-gamut: srgb)": true, "(color-gamut: p3)": true, "(color-gamut: rec2020)": false, "(dynamic-range: standard)": true,
        "(dynamic-range: high)": false, "(prefers-reduced-transparency)": false, "(prefers-reduced-transparency: no-preference)": true,
        "(grid: 0)": true, "(grid)": false,
      };
      Object.keys(expect).forEach(function (q) { check(m(q) === expect[q], "matchMedia(" + JSON.stringify(q) + ") = " + expect[q]); });
      check(innerWidth === 402 && innerHeight === 778 && devicePixelRatio === 3 && screen.height === 874, "viewport metrics");
      S.media = [];
      var dark = matchMedia("(prefers-color-scheme: dark)");
      dark.addEventListener("change", function (e) { S.media.push("dark:" + e.matches); });
      var wide = matchMedia("(min-width: 600px)");
      wide.onchange = function (e) { S.media.push("wide:" + e.matches); };
      window.addEventListener("resize", function () { S.media.push("resize:" + innerWidth); });
      same(__webTest.calls(), ["observe route", "observe env"], "matchMedia listeners start the env observer");
      __webTest.emit("env", env({ dark: true }));
      __webTest.emit("env", env({ dark: true, width: 800, height: 380 }));
      __webTest.emit("env", env({ dark: true, width: 800, height: 380 }));
      same(S.media, ["dark:true", "resize:800", "wide:true"], "change events only when the result flips; resize on size changes");
      check(m("(orientation: landscape)") && innerWidth === 800, "values follow the observed environment");
      // the Android twin draws sRGB (env gamut "srgb", NNWebBridge): p3 does not hold there, as Chrome answers on that surface
      __webTest.emit("env", env({ gamut: "srgb" }));
      check(m("(color-gamut: srgb)") && !m("(color-gamut: p3)") && m("(color-gamut)") && m("not (color-gamut: p3)"), "color-gamut on an sRGB runtime (Android)");
      __webTest.emit("env", env({}));
    },
  },
  {
    name: "window.visualViewport: the keyboard's cover and native's pan (overlay-keyboard)",
    run() {
      var vv = window.visualViewport;
      check(vv && vv.width === 402 && vv.height === 778 && vv.offsetTop === 0 && vv.offsetLeft === 0 && vv.scale === 1 && String(vv) === "[object VisualViewport]",
        "the layout viewport while no keyboard shows: " + (vv && [vv.width, vv.height, vv.offsetTop]));
      var ev = [];
      vv.addEventListener("resize", function () { ev.push("resize:" + vv.height); });
      vv.onscroll = function () { ev.push("scroll:" + vv.offsetTop + "/" + vv.pageTop); };
      __webTest.emit("env", env({ keyboard: 336 }));
      check(innerHeight === 778 && vv.height === 442, "the keyboard shrinks the visual viewport, not innerHeight: " + [innerHeight, vv.height]);
      __webTest.emit("env", env({ keyboard: 336, pan: 120 }));
      __webTest.emit("env", env({ keyboard: 336, pan: 120 }));
      __webTest.emit("env", env({}));
      same(ev, ["resize:442", "scroll:120/120", "resize:778", "scroll:0/0"], "resize when its size changes, scroll when native pans it (once per change)");
    },
  },
  {
    name: "navigator, lifecycle, online/offline",
    run() {
      check(/iPhone OS 26_4.*AppleWebKit.*NextNative$/.test(navigator.userAgent), "userAgent");
      check(navigator.language === "en-US" && navigator.languages.join() === "en-US,pt-PT" && navigator.platform === "iPhone", "language(s), platform");
      check(navigator.onLine === true && navigator.cookieEnabled && navigator.product === "Gecko", "onLine, cookieEnabled, product");
      var events = [];
      ["online", "offline", "focus", "blur", "visibilitychange", "pagehide", "pageshow"].forEach(function (type) {
        window.addEventListener(type, function (e) { events.push(type + (e.persisted ? "(persisted)" : "")); });
      });
      __webTest.emit("network", '{"online":false}');
      check(navigator.onLine === false, "offline from the path monitor");
      __webTest.emit("network", '{"online":false}');
      __webTest.emit("network", '{"online":true}');
      __webTest.emit("lifecycle", '{"event":"blur"}');
      __webTest.emit("lifecycle", '{"event":"visibilitychange"}');
      __webTest.emit("lifecycle", '{"event":"pagehide","persisted":true}');
      __webTest.emit("lifecycle", '{"event":"pageshow","persisted":true}');
      __webTest.emit("lifecycle", '{"event":"focus"}');
      same(events, ["offline", "online", "blur", "visibilitychange", "pagehide(persisted)", "pageshow(persisted)", "focus"], "platform events");
      // juno-native-apis: visibilitychange fires on a change only (iOS's system sign-in sheet hides the page; the app
      // backgrounded meanwhile reports hidden again)
      events.length = 0;
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"hidden"}');
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"hidden"}');
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"visible"}');
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"visible"}');
      same(events, ["visibilitychange", "visibilitychange"], "visibilitychange on a change only");
      check(__webTest.calls().indexOf("observe network") >= 0 && __webTest.calls().indexOf("observe lifecycle") >= 0, "observers started on demand");
      resolves(navigator.clipboard.writeText("copied ✓").then(function () { return navigator.clipboard.readText(); }), "clipboard");
      // (a share needs a tap in the last 5 s and consumes it, as Chrome: web-share-files; files: jsc/share.js)
      __nnMountIsland(-48, "[project]/app/counter.tsx [app-client] (ecmascript)", "default", JSON.stringify({ label: "Share taps" }));
      nn.tap(nn.byText(-48, "Share taps"));
      resolves(navigator.share({ title: "T", text: "hi", url: "/x" }), "shared");
      rejects(navigator.share({ text: "busy" }), "shareBusy"); // (one share at a time; its activation is consumed anyway)
      check(!navigator.canShare({}) && navigator.canShare({ url: "/" }), "canShare");
      // navigator.vibrate as haptics (SPEC §10.8): an impact per vibration by its length, at its start; [] / 0 cancels
      var haptics = function () { return __webTest.calls().filter(function (c) { return /^haptic /.test(c); }); };
      check(navigator.vibrate(10) === true && navigator.vibrate(0) === true && navigator.vibrate([]) === true, "vibrate returns true");
      navigator.vibrate([40, 5000, 20]);
      navigator.vibrate([20, 1, 10, 1, 0, 1, 60]);
      same(haptics(), ["haptic light", "haptic heavy", "haptic medium"], "vibrate: the first impact at once (10 light, 40 heavy, 20 medium)");
    },
  },
  {
    name: "vibrate's pattern played",
    run() {
      // the [20, 1, 10, 1, 0, 1, 60] pattern's rest (21 ms and 33 ms in: light, then heavy; the 0 is skipped); the
      // [40, 5000, 20] pattern's 20 was cancelled by the second call
      same(__webTest.calls().filter(function (c) { return /^haptic /.test(c); }), ["haptic light", "haptic heavy", "haptic medium", "haptic light", "haptic heavy"],
        "vibrate: the pattern's later impacts, the replaced pattern's not");
      // durations convert as WebIDL unsigned long like browsers (headless Chrome 157 returns false, never throws): NaN /
      // 'abc' -> 0 (cancel), -1 wraps to 2^32 - 1 (clamped to 10 s: heavy); only a missing argument or a BigInt throws
      var before = __webTest.calls().filter(function (c) { return /^haptic /.test(c); }).length;
      var results = [-1, NaN, "abc", [-1]].map(function (v) { try { return navigator.vibrate(v); } catch (e) { return e.name; } });
      same(results, [true, true, true, true], "vibrate: -1, NaN, 'abc', [-1] convert instead of throwing");
      same(__webTest.calls().filter(function (c) { return /^haptic /.test(c); }).slice(before), ["haptic heavy", "haptic heavy"],
        "vibrate: -1 and [-1] wrap to long (heavy); NaN and 'abc' are 0");
      var missing = "", big = "";
      try { navigator.vibrate(); } catch (e) { missing = e.name; }
      try { navigator.vibrate(1n); } catch (e) { big = e.name; }
      check(missing === "TypeError" && big === "TypeError", "vibrate: a missing argument and a BigInt throw TypeError");
    },
  },
  {
    name: "clipboard and share settled",
    run() {
      check(S.clipboard === "copied ✓", "clipboard round trip");
      check(S.shared === undefined && __webTest.calls().some(function (c) { return c === "share text=hi title=T url=" + location.origin + "/x"; }), "share resolves; url absolute");
      check(S.shareBusy.error && S.shareBusy.error.name === "NotAllowedError", "a second share in one tap: NotAllowedError (the tap was consumed)");
      nn.tap(nn.byText(-48, "Share taps"));
      rejects(navigator.share({ text: "cancel" }), "shareCancel");
    },
  },
  {
    name: "share cancelled",
    run() { check(S.shareCancel.error && S.shareCancel.error.name === "AbortError", "a cancelled share rejects with AbortError"); },
  },
  {
    name: "location and history (shallow, per screen)",
    run() {
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, segments: ["start"], screen: 7 }), 7);
      S.nav = __nnMountIsland(-50, "[project]/app/nav.tsx", "default", "{}");
      S.navInScreen = __nnMountIsland(-51, "[project]/app/nav.tsx", "default", "{}", 7); // reads screen 7's RouteContext
      check(nn.text(-50).indexOf("at /start tab=2") >= 0, "next/navigation reads the route");
      check(location.href === location.origin + "/start?tab=2" && location.pathname === "/start" && location.search === "?tab=2", "location from the route");
      check(/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) && history.length === 1 && history.state !== null && history.state.__NA === true,
        "origin is the server; one entry, whose state is Next's router marker (as Chrome under Next: app code reads history.state.x)");
      nn.tap(nn.byText(-50, "Same origin"));
      check(__test.navigations().slice(-1)[0] === location.origin + "/abs?y=1", "next/link to an absolute URL of the app's origin navigates in the app (Rallly's poll links): " + __test.navigations().join());
      S.pops = [];
      S.hashes = [];
      window.addEventListener("popstate", function (e) { S.pops.push(JSON.stringify(e.state) + "@" + location.pathname + location.search); });
      window.addEventListener("hashchange", function (e) { S.hashes.push(e.oldURL.replace(location.origin, "") + ">" + e.newURL.replace(location.origin, "")); });
      history.pushState({ n: 1 }, "", "?tab=3#top");
      check(location.search === "?tab=3" && location.hash === "#top" && history.state.n === 1 && history.length === 2, "pushState changes the URL and adds an entry");
      check(history.state.__NA === true, "pushState data gets the router's marker, as Next's patched pushState (copyNextJsInternalHistoryState)");
    },
  },
  {
    // React re-renders route subscribers in a microtask, after the step
    name: "after pushState",
    run() {
      check(nn.text(-50).indexOf("at /start tab=3") >= 0, "useSearchParams follows pushState, as in the App Router: " + nn.text(-50));
      check(nn.text(-51).indexOf("at /start tab=3") >= 0, "also in an island of the screen (RouteContext): " + nn.text(-51));
      history.replaceState({ n: 2 }, "", "/start/deeper");
      check(location.pathname === "/start/deeper" && history.state.n === 2 && history.length === 2, "replaceState");
      try { history.pushState(null, "", "https://elsewhere.example/"); check(false, "cross-origin"); } catch (e) { check(e.name === "SecurityError", "cross-origin pushState throws SecurityError"); }
      try { history.pushState({ f: function () {} }, ""); check(false, "uncloneable"); } catch (e) { check(e.name === "DataCloneError", "state is structured-cloned"); }
      history.back();
      check(location.pathname === "/start/deeper" && S.pops.length === 0, "back(): a traversal task (the URL and popstate later, as in Chrome)");
    },
  },
  {
    name: "popstate, native navigation",
    run() {
      same(S.pops, ['{"__NA":true}@/start?tab=2'], "popstate after back() (native stepped back through the page's entries)");
      check(location.search === "?tab=2" && history.length === 2, "back(): the entry before, the forward one kept");
      history.forward();
    },
  },
  {
    name: "after forward",
    run() {
      check(location.pathname === "/start/deeper" && S.pops[1] === '{"n":2,"__NA":true}@/start/deeper', "forward(): the replaced entry and its state");
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, screen: 7 }), 7); // a dispatch on the same screen
      check(location.pathname === "/start/deeper", "native route updates keep the screen's shallow entry");
      location.assign("/other?x=1");
      location.replace("/replaced");
      location.href = "https://example.com/out";
      location.reload();
      // next-script-strategies: an app's own pushState wrapper (plausible's page views) sees a native push, as Next's
      // router calls pushState on the web; the History method itself adds no entry then
      var seen = [], ownPush = history.pushState;
      history.pushState = function () { ownPush.apply(this, arguments); seen.push(location.pathname + ":" + history.length); };
      __webTest.emit("route", JSON.stringify({ screen: 8, route: "/pushed", depth: 2, pop: false }));
      check(location.pathname === "/pushed", "a native push shows its route");
      same(seen, ["/pushed:" + history.length], "the app's pushState wrapper saw the push, no entry added");
      __webTest.emit("route", JSON.stringify({ screen: 7, route: "/start?tab=2", depth: 1, pop: true }));
      check(location.pathname === "/start/deeper", "a native pop restores the screen's own entry");
      check(seen.length === 1, "a pop is popstate, not pushState: " + seen.join());
      delete history.pushState;
      history.go(-1);
    },
  },
  {
    name: "go(-1) twice",
    run() {
      check(location.search === "?tab=2", "go(-1): the page's first entry");
      history.go(-1);
    },
  },
  {
    name: "fragment navigation",
    run() {
      var calls = __webTest.calls().filter(function (c) { return !/^observe|^share|^haptic/.test(c); });
      same(calls, ["same state /start?tab=3#top", "same state replace /start/deeper", "push /other?x=1", "replace /replaced", "reload", "back"],
        "pushState/replaceState, assign/replace/reload reach the native router; go(-1) past the page's entries goes back a page");
      check(__test.navigations().indexOf("open https://example.com/out") >= 0, "another origin opens outside the app");
      var pops = S.pops.length;
      location.hash = "#sec";
      check(location.hash === "#sec" && S.pops.length === pops + 1 && S.hashes.length === 0, "location.hash: popstate now, hashchange as a task");
      location.hash = "sec";
      check(S.pops.length === pops + 1, "the same fragment again: no navigation");
    },
  },
  {
    name: "popstate on native pop, hashchange",
    run() {
      // in order: back(), forward(), the native pop, go(-1), the fragment navigation
      same(S.pops, ['{"__NA":true}@/start?tab=2', '{"n":2,"__NA":true}@/start/deeper', '{"n":2,"__NA":true}@/start/deeper', '{"__NA":true}@/start?tab=2', "null@/start?tab=2"], "popstate: back, forward, native pop, go(-1), fragment");
      same(S.hashes, ["/start?tab=2>/start?tab=2#sec"], "hashchange after the fragment navigation");
      same(__webTest.calls().filter(function (c) { return /^same link/.test(c); }), ["same link /start?tab=2#sec"], "the fragment's entry is native's too (its scroll, :target)");
      check(location.hash === "#sec" && history.length === 2, "fragment navigation stays on the screen, one entry more");
      __webTest.emit("route", JSON.stringify({ screen: 7, op: "traverse", url: "/start?tab=2", index: 0, events: true }));
      check(location.hash === "" && S.pops.length === 6, "native back over the fragment's entry (the back button, a swipe): popstate");
    },
  },
  {
    name: "after a native traversal",
    run() {
      same(S.hashes.slice(1), ["/start?tab=2#sec>/start?tab=2"], "hashchange after the native traversal");
      var pops = S.pops.length, len = history.length;
      location.hash = "";
      check(location.href === location.origin + "/start?tab=2#" && location.hash === "" && S.pops.length === pops + 1 && history.length === len,
        "location.hash = '': a same-document entry of the empty fragment (Chrome: /#, popstate; forward entry replaced): " + location.href);
      same(__webTest.calls().filter(function (c) { return /^same link/.test(c); }).slice(-1), ["same link /start?tab=2#"], "native gets the empty fragment's entry (its scroll to the top)");
      location.hash = "#";
      check(S.pops.length === pops + 1, "the empty fragment again: no navigation");
      __nnUnmountIsland(S.nav);
      // android-segment-navigation: a segment push sends its route before its islands mount (their mount effects run
      // before native's "route" event); the route carries the screen's same-document entries, so history.length counts
      // them from the first effect (Chrome: one more after each push). MAIN: the new route started a one-entry history
      var len = history.length;
      __nnSetRoute(JSON.stringify({ pathname: "/seg", search: "", params: {}, segments: ["seg"], screen: 12 }), 12);
      var one = history.length; // (a screen with one entry: native's count)
      __nnSetRoute(JSON.stringify({ pathname: "/seg/b", search: "", params: {}, segments: ["seg", "b"], screen: 12, urls: ["/seg", "/seg/a", "/seg/b"], index: 2 }), 12);
      check(location.pathname === "/seg/b" && history.length === one + 2, "a segment entry's route with its entries: history.length " + history.length + " (" + one + " + 2)");
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, segments: ["start"], screen: 7 }), 7);
      for (var keyed of [false, true]) {
        function visit(path, urls, index) {
          __nnSetRoute(JSON.stringify({ pathname: path, search: "", params: {}, segments: [], screen: keyed ? 15 : 14,
            historyKey: keyed ? path : undefined, urls: urls, index: index }));
        }
        visit("/first", ["/first"], 0);
        history.pushState({ item: 42 }, "");
        visit("/next", keyed ? ["/next"] : ["/first", "/first", "/next"], keyed ? 0 : 2);
        check(history.state.item === undefined, "a new page has fresh history state");
        visit("/first", keyed ? ["/first", "/first"] : ["/first", "/first", "/next"], 1);
        check(history.state.item === 42, "a duplicate URL keeps its state when traversing across pages");
      }
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, segments: ["start"], screen: 7 }), 7);
      check(history.length === len, "screen 7 again: its own entries");
    },
  },
  {
    // traversal-popstate-parity: history.go(-3) from /m#x (screen 42, a second page of /m) over /m and /n (41) to the
    // first /m (40). Native shows the page it passes without events (`events` false), then the destination: one
    // popstate, and the hashchange compares the URL the traversal left with the destination (Chrome 158: one popstate;
    // hashchange only when the URLs differ by the fragment alone). MAIN: two popstates, no hashchange (each pop read the
    // URL of the page native had already shown).
    name: "a traversal over several pages",
    run() {
      __webTest.newDocument(); // (the fake navigator's entries: /m#x's alone, so its traverse(-3) goes back a page)
      __webTest.emit("route", JSON.stringify({ screen: 40, route: "/m", depth: 2, pop: false }));
      __webTest.emit("route", JSON.stringify({ screen: 41, route: "/n", depth: 3, pop: false }));
      __webTest.emit("route", JSON.stringify({ screen: 42, route: "/m", depth: 4, pop: false }));
      location.hash = "x";
      S.popsBefore = S.pops.length;
      S.hashesBefore = S.hashes.length + 1; // (the fragment navigation's hashchange is a task: it comes first)
      history.go(-3); // (a task: native's traversal next)
    },
  },
  {
    name: "history.go(-3) over two pages",
    run() {
      // as iOS sends them: each page's route at once (__nnSetRoute), the "route" events on a later turn
      __nnSetRoute(JSON.stringify({ pathname: "/n", search: "", params: {}, screen: 41 }), 41);
      __nnSetRoute(JSON.stringify({ pathname: "/m", search: "", params: {}, screen: 40 }), 40);
      __webTest.emit("route", JSON.stringify({ screen: 41, route: "/n", depth: 3, pop: true, events: false }));
      __webTest.emit("route", JSON.stringify({ screen: 40, route: "/m", depth: 2, pop: true }));
      same(S.pops.slice(S.popsBefore), ['{"__NA":true}@/m'], "one popstate, for the destination");
    },
  },
  {
    name: "after a traversal over several pages",
    run() {
      same(S.hashes.slice(S.hashesBefore - 1), ["/m>/m#x", "/m#x>/m"], "hashchange: the fragment's, then from the URL the traversal left (/m#x) to /m");
      __webTest.emit("route", JSON.stringify({ screen: 41, route: "/n", depth: 3, pop: false }));
      __nnSetRoute(JSON.stringify({ pathname: "/m", search: "", params: {}, screen: 40 }), 40);
      __webTest.emit("route", JSON.stringify({ screen: 40, route: "/m", depth: 2, pop: true }));
      same(S.pops.slice(S.popsBefore + 1), ['{"__NA":true}@/m'], "a pop from another path: popstate");
      S.hashesBefore = S.hashes.length;
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, segments: ["start"], screen: 7 }), 7);
    },
  },
  {
    name: "no hashchange across paths",
    run() {
      check(S.hashes.length === S.hashesBefore, "/n back to /m: no hashchange (" + S.hashes.slice(S.hashesBefore) + ")");
    },
  },
  {
    // traversal-forward-popstate: history.go(2) to pages a back left: native opens them again (pushes on its stack) and
    // marks their "route" events `traverse`, the page on the way with `events` false. Chrome 158: one popstate, for the
    // destination; Next's onRouterTransitionStart "traverse"; the app's pushState wrapper is not called. MAIN: no
    // popstate, the wrapper told twice, onRouterTransitionStart "push".
    name: "a forward traversal over pages",
    run() {
      var seen = [], types = [], ownPush = history.pushState, hook = globalThis.__nnInstrumentation;
      history.pushState = function () { ownPush.apply(this, arguments); seen.push(location.pathname); };
      globalThis.__nnInstrumentation = { onRouterTransitionStart: function (url, type) { types.push(type + " " + url); } };
      var pops = S.pops.length;
      __webTest.emit("route", JSON.stringify({ screen: 43, route: "/n", depth: 3, pop: false, traverse: true, events: false }));
      __webTest.emit("route", JSON.stringify({ screen: 44, route: "/k", depth: 4, pop: false, traverse: true }));
      same(S.pops.slice(pops), ['{"__NA":true}@/k'], "one popstate, for the destination");
      same(seen, [], "the app's pushState wrapper is not told");
      same(types, ["traverse /k"], "onRouterTransitionStart: traverse, once");
      __webTest.emit("route", JSON.stringify({ screen: 45, route: "/p", depth: 5, pop: false }));
      same(seen, ["/p"], "a push after it: told");
      delete history.pushState;
      globalThis.__nnInstrumentation = hook;
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {}, segments: ["start"], screen: 7 }), 7);
    },
  },
  {
    name: "requestAnimationFrame, setInterval, queueMicrotask, performance",
    run() {
      S.frames = [];
      var start = performance.now();
      requestAnimationFrame(function f(ts) { S.frames.push(ts - start); if (S.frames.length < 4) requestAnimationFrame(f); });
      S.cancelled = false;
      cancelAnimationFrame(requestAnimationFrame(function () { S.cancelled = true; }));
      // a callback cancelled by an earlier one of the same frame does not run (HTML: the frame skips it)
      var later;
      requestAnimationFrame(function () { cancelAnimationFrame(later); });
      later = requestAnimationFrame(function () { S.cancelled = true; });
      S.ticks = 0;
      var id = setInterval(function () { if (++S.ticks === 3) clearInterval(id); }, 5);
      var order = [];
      queueMicrotask(function () { order.push("micro"); });
      Promise.resolve().then(function () { order.push("promise"); });
      order.push("sync");
      S.order = order;
      performance.mark("a");
      performance.mark("b", { detail: { x: 1 } });
      var m = performance.measure("a-b", "a", "b");
      check(m.entryType === "measure" && m.duration >= 0 && performance.getEntriesByName("b")[0].detail.x === 1, "mark/measure");
      performance.clearMarks();
      check(performance.getEntriesByType("mark").length === 0 && performance.getEntriesByType("measure").length === 1, "clearMarks");
    },
  },
  {
    name: "frames and timers ran",
    run() {
      check(S.frames.length === 4 && S.frames.every(function (t, i) { return t > 0 && (i === 0 || t > S.frames[i - 1]); }), "4 frames, increasing performance.now() timestamps: " + S.frames.map(Math.round));
      check(!S.cancelled, "cancelAnimationFrame, also from a callback of the same frame");
      check(S.ticks === 3, "setInterval ran 3 times, then clearInterval");
      same(S.order, ["sync", "micro", "promise"], "queueMicrotask order");
    },
  },
  {
    name: "Headers, Request, Response",
    run() {
      var h = new Headers({ "Content-Type": "text/plain", "X-A": "1" });
      h.append("x-a", "2");
      h.append("Set-Cookie", "a=1");
      h.append("set-cookie", "b=2");
      check(h.get("x-A") === "1, 2" && h.has("content-type") && h.getSetCookie().join("|") === "a=1|b=2", "case-insensitive, combined, getSetCookie");
      same(Array.from(h.keys()), ["content-type", "set-cookie", "set-cookie", "x-a"], "sorted iteration, set-cookie apart");
      try { h.append("bad name", "x"); check(false, "invalid"); } catch (e) { check(e instanceof TypeError, "invalid header names throw"); }
      check(new Headers([["a", " padded "]]).get("a") === "padded", "values are trimmed");
      var r = new Request("/echo?q=1", { method: "post", body: "x", headers: { a: "b" } });
      check(r.url === location.origin + "/echo?q=1" && r.method === "POST" && r.headers.get("content-type") === "text/plain;charset=UTF-8", "Request: absolute URL, method, default content type");
      try { new Request("/x", { method: "GET", body: "x" }); check(false, "GET body"); } catch (e) { check(e instanceof TypeError, "GET with body throws"); }
      check(new Request("/x", { method: "patch" }).method === "patch", "only the standard methods are uppercased");
      var guarded = new Request("/x", { headers: { Cookie: "a=1", "Accept-Encoding": "gzip", "Sec-Ch-X": "1", "Proxy-X": "1", "X-HTTP-Method-Override": "TRACE", "X-Method-Override": "PATCH", "X-OK": "1" } });
      guarded.headers.set("referer", "https://x.example/");
      guarded.headers.append("Host", "x.example");
      same(Array.from(guarded.headers.keys()), ["x-method-override", "x-ok"], "a Request's headers drop forbidden request headers (Fetch guard \"request\")");
      check(guarded.clone().headers.set("cookie", "b") === undefined && !guarded.clone().headers.has("cookie"), "and so do a clone's");
      check(new Headers({ Cookie: "a=1" }).get("cookie") === "a=1", "a plain Headers keeps them (guard \"none\")");
      resolves(Promise.all([new Response("héllo").text(), Response.json({ a: [1] }).json(), new Response(new Uint8Array([1, 2])).arrayBuffer(),
        new Response("blob", { headers: { "content-type": "text/x" } }).blob().then(function (b) { return b.text().then(function (t) { return b.type + ":" + b.size + ":" + t; }); }),
        r.clone().text(), new Response(new URLSearchParams("a=1&b=2")).text()]), "bodies");
      var used = new Response("once");
      used.text();
      check(used.bodyUsed, "bodyUsed");
      rejects(used.text(), "reuse");
      check(Response.redirect("/to", 307).headers.get("location") === location.origin + "/to" && Response.error().type === "error", "Response.redirect / error");
      try { new Response(null, { status: 600 }); check(false, "status"); } catch (e) { check(e instanceof RangeError, "status outside 200–599 throws"); }
      var chunks = [];
      resolves((async function () { for await (var c of new Response("streamed").body) chunks.push(new TextDecoder().decode(c)); return chunks.join(""); })(), "iterated");
    },
  },
  {
    name: "bodies settled",
    run() {
      check(S.bodies[0] === "héllo" && S.bodies[1].a[0] === 1 && new Uint8Array(S.bodies[2]).join() === "1,2", "text, json, arrayBuffer");
      check(S.bodies[3] === "text/x:4:blob" && S.bodies[4] === "x" && S.bodies[5] === "a=1&b=2", "blob, clone, URLSearchParams body");
      check(S.reuse.error instanceof TypeError, "a used body rejects");
      check(S.iterated === "streamed", "for await over response.body");
    },
  },
  {
    name: "fetch: start",
    run() {
      resolves(fetch("/json").then(function (r) { S.jsonRes = r; return r.json(); }), "json");
      resolves(fetch(new Request("/text")).then(function (r) { return r.text(); }), "text");
      resolves(fetch("/bytes").then(function (r) { return r.bytes(); }), "bytes");
      resolves(fetch("/echo", { method: "POST", body: JSON.stringify({ hi: "✓" }), headers: { "Content-Type": "application/json", "X-Custom": "yes", "Accept-Encoding": "identity", Cookie: "forged=1", "Sec-Forged": "1" } }).then(function (r) { return r.json(); }), "echoJSON");
      resolves(fetch("/echo", { method: "PUT", body: new Uint8Array([0, 255, 1]) }).then(function (r) { return r.json(); }), "echoBytes");
      resolves(fetch("/echo", { method: "POST", body: new URLSearchParams({ a: "1 2", b: "é" }) }).then(function (r) { return r.json(); }), "echoForm");
      var form = { [Symbol.toStringTag]: "FormData", [Symbol.iterator]: function* () { yield ["field", "v\nline"]; yield ["file", new Blob(["data"], { type: "text/plain" })]; } };
      resolves(fetch("/echo", { method: "POST", body: form }).then(function (r) { return r.json(); }), "echoMultipart");
      resolves(fetch("/stream").then(async function (r) {
        var reader = r.body.getReader(), parts = [];
        for (;;) { var x = await reader.read(); if (x.done) break; parts.push(new TextDecoder().decode(x.value)); }
        return parts;
      }), "stream");
      resolves(fetch("/redirect").then(function (r) { return { status: r.status, redirected: r.redirected, url: r.url }; }), "followed");
      resolves(fetch("/redirect", { redirect: "manual" }).then(function (r) { return { status: r.status, location: r.headers.get("location") }; }), "manual");
      rejects(fetch("/redirect", { redirect: "error" }), "redirectError");
      resolves(fetch("/status/404").then(function (r) { return { ok: r.ok, status: r.status, statusText: r.statusText }; }), "notFound");
      resolves(fetch("/json", { method: "HEAD" }).then(function (r) { return { body: r.body, status: r.status }; }), "head");
      rejects(fetch("http://127.0.0.1:9/"), "refused");
      rejects(fetch("ftp://example.com/x"), "scheme");
      resolves(fetch("data:text/plain;charset=utf-8,h%C3%A9").then(function (r) { return r.text(); }), "dataURL");
      // a 2 MB base64 image (String.fromCharCode(...bytes) overflowed JSC's argument limit), the fragment dropped, the
      // MIME type serialized (Chrome 157: 2 000 000 B; "abc"; text/plain;charset=UTF-8)
      var big = "QUJD".repeat(2000000 / 3 * 4 / 4);
      resolves(fetch("data:image/png;base64," + big).then(function (r) { return r.arrayBuffer().then(function (b) { return [b.byteLength, r.headers.get("content-type"), new Uint8Array(b)[2]]; }); }), "dataURLBig");
      resolves(fetch("data:TEXT/Plain;Charset=UTF-8,abc#frag").then(function (r) { return r.text().then(function (t) { return [t, r.headers.get("content-type"), r.url]; }); }), "dataURLFragment");
      // file: only inside the app's Caches (the camera's photo uploads: fetch(photo.uri).then(r => r.blob())), else
      // Chrome's rejection: TypeError "Failed to fetch" (Chrome 157; security-fetch-and-links F7)
      var cached = __webTest.cacheFiles();
      resolves(fetch(cached[0]).then(function (r) { return r.blob().then(function (b) { return [r.status, b.type, b.size]; }); }), "fileURL");
      rejects(fetch("file:///etc/hosts"), "fileOutside");
      rejects(fetch(cached[1]), "fileLink");
      rejects(fetch(cached[0].replace(/[^/]+$/, "..%2F..%2F..%2FPreferences%2Fx.plist")), "fileDots");
      rejects(fetch(cached[2]), "fileOtherCache"); // Caches outside the folders JS gets files from (URLCache's Cache.db)
      var c = new AbortController();
      rejects(fetch("/slow?ms=2000", { signal: c.signal }), "aborted");
      setTimeout(function () { c.abort(); }, 30);
      rejects(fetch("/slow?ms=2000", { signal: AbortSignal.timeout(30) }), "timedOut");
      rejects(fetch("/json", { signal: AbortSignal.abort() }), "preAborted");
      var mid = new AbortController();
      // A read can combine multiple HTTP writes. Abort during the idle gap
      // after the opening comment, while the response is still in progress.
      resolves(fetch("/sse-idle?ms=5000", { signal: mid.signal }).then(async function (r) {
        var body = r.body.getReader(), prefix = "", decoder = new TextDecoder();
        while (prefix.length < ": open\n\n".length) {
          var part = await body.read();
          if (part.done) return "ended before abort";
          prefix += decoder.decode(part.value);
        }
        mid.abort();
        return body.read().then(function () { return "kept reading"; }, function (e) { return prefix + " then " + e.name; });
      }), "midBodyAbort");
      resolves(fetch("/stream").then(function (r) { var c = r.clone(); return Promise.all([r.text(), c.text()]); }), "cloned");
    },
  },
  {
    name: "fetch: results",
    run() {
      same(S.json, { a: 1, s: "é" }, "json()");
      var r = S.jsonRes;
      check(r.ok && r.status === 200 && r.statusText === "OK" && r.type === "basic" && r.url === location.origin + "/json" && !r.redirected, "response fields");
      check(r.headers.get("content-type") === "application/json", "response headers");
      try { r.headers.set("x", "y"); check(false, "immutable"); } catch (e) { check(e instanceof TypeError, "response headers are immutable"); }
      check(S.text === "héllo wörld", "text() decodes UTF-8");
      check(S.bytes instanceof Uint8Array && S.bytes.length === 256 && S.bytes[255] === 255, "bytes()");
      check(S.echoJSON.body === '{"hi":"✓"}' && S.echoJSON.headers["x-custom"] === "yes" && S.echoJSON.headers["content-type"] === "application/json", "POST JSON body and headers");
      check(/NextNative/.test(S.echoJSON.headers["user-agent"]) && S.echoJSON.headers.accept === "*/*", "default User-Agent and Accept");
      check(/gzip/.test(S.echoJSON.headers["accept-encoding"]) && !/forged/.test(S.echoJSON.headers.cookie ?? "") && !("sec-forged" in S.echoJSON.headers), "forbidden request headers the page set never reach the server: " + S.echoJSON.headers["accept-encoding"]);
      __nnDocument.cookie = "nn_doc=1; path=/";
      check(__nnDocument.cookie.split("; ").includes("nn_doc=1"), "document.cookie (document-lite: the islands bundle rewrites document.cookie) round-trips: " + __nnDocument.cookie);
      check(__nnDocument.visibilityState === "visible" && __nnDocument.hidden === false, "document.visibilityState and hidden");
      check(__nnDocument.querySelector("#nowhere") === null && __nnDocument.getElementById("nowhere") === null, "document.querySelector(#id) of no element is null");
      check(S.echoJSON.headers.origin === location.origin, "a POST carries the page's Origin, as in a browser (CSRF checks): " + S.echoJSON.headers.origin);
      check(S.echoBytes.method === "PUT" && S.echoBytes.bytes === 3, "binary body");
      check(S.echoForm.body === "a=1+2&b=%C3%A9" && /x-www-form-urlencoded/.test(S.echoForm.headers["content-type"]), "URLSearchParams body");
      var mp = S.echoMultipart;
      check(/^multipart\/form-data; boundary=/.test(mp.headers["content-type"]) && mp.body.indexOf('name="field"\r\n\r\nv\r\nline\r\n') > 0 &&
        mp.body.indexOf('name="file"; filename="blob"\r\nContent-Type: text/plain\r\n\r\ndata\r\n') > 0, "FormData bodies are multipart");
      check(S.stream.length >= 2 && S.stream.join("") === "chunk1chunk2chunk3", "streamed body arrives in chunks: " + JSON.stringify(S.stream));
      same(S.followed, { status: 200, redirected: true, url: location.origin + "/json" }, "redirects are followed");
      same(S.manual, { status: 302, location: "/json" }, "redirect: manual returns the redirect");
      check(S.redirectError.error instanceof TypeError, "redirect: error rejects");
      same(S.notFound, { ok: false, status: 404, statusText: "Not Found" }, "404");
      same(S.head, { body: null, status: 200 }, "HEAD has a null body");
      check(S.refused.error instanceof TypeError && S.refused.error.message === "Load failed" && !!S.refused.error.cause, "network errors: TypeError 'Load failed' with a cause");
      check(S.scheme.error instanceof TypeError, "unsupported schemes reject");
      check(S.dataURL === "hé", "data: URLs");
      same(S.fileURL, [200, "image/jpeg", 12], "a file: URL in the app's Caches");
      ["fileOutside", "fileLink", "fileDots", "fileOtherCache"].forEach(function (k) {
        check(S[k].error instanceof TypeError && S[k].error.message === "Failed to fetch" && /^Fetch API cannot load file:.*outside the app's cache directory$/.test(S[k].error.cause), k + " rejects: " + (S[k].error ? S[k].error.message : JSON.stringify(S[k])));
      });
      same(S.dataURLBig, [1999998, "image/png", 67], "a 2 MB base64 data: URL");
      same(S.dataURLFragment, ["abc", "text/plain;charset=UTF-8", "data:TEXT/Plain;Charset=UTF-8,abc"], "data: URL fragment and type, as Chrome");
      check(S.aborted.error && S.aborted.error.name === "AbortError", "abort() rejects with AbortError");
      check(S.timedOut.error && S.timedOut.error.name === "TimeoutError", "AbortSignal.timeout rejects with TimeoutError");
      check(S.preAborted.error && S.preAborted.error.name === "AbortError", "an aborted signal rejects at once");
      same(S.cloned, ["chunk1chunk2chunk3", "chunk1chunk2chunk3"], "clone() tees the native body");
      check(S.midBodyAbort === ": open\n\n then AbortError", "aborting while reading errors the body: " + S.midBodyAbort);
    },
  },
  {
    name: "fetch: cookies (shared HTTPCookieStorage)",
    run() {
      resolves(fetch("/set-cookie").then(function () { return fetch("/cookie"); }).then(function (r) { return r.json(); }).then(function (j) {
        return fetch("/cookie", { credentials: "omit" }).then(function (r) { return r.json(); }).then(function (k) { return [j.cookie, k.cookie]; });
      }), "cookies");
    },
  },
  {
    name: "fetch: cookies checked",
    run() {
      check(/nn-a=1/.test(S.cookies[0]) && /nn-b=2/.test(S.cookies[0]), "Set-Cookie stored and sent back: " + S.cookies[0]);
      check(S.cookies[1] === null, "credentials: omit sends none");
    },
  },
  {
    name: "alert, confirm, prompt",
    run() {
      check(typeof alert === "function" && typeof confirm === "function" && typeof prompt === "function", "alert, confirm and prompt are functions");
      __webTest.answerDialogs(JSON.stringify(["", null, "", "Grace", null, ""]), 0);
      var answers = [alert("Hi"), confirm("Sure?"), confirm(), prompt("Name?", "Ada"), prompt("Name?"), alert()];
      check(answers[0] === undefined && answers[5] === undefined, "alert returns undefined");
      check(answers[1] === false && answers[2] === true, "confirm returns a boolean (Cancel false, OK true)");
      check(answers[3] === "Grace" && answers[4] === null, "prompt returns the text, or null for Cancel");
      same(__webTest.dialogs(), ["alert|Hi|", "confirm|Sure?|", "confirm||", "prompt|Name?|Ada", "prompt|Name?|", "alert||"], "dialogs shown");
      // WebIDL conversions: alert(undefined) is "undefined" (the one-argument overload), optional ones default to ""
      alert(undefined); confirm(undefined); prompt(null, undefined); prompt(5, 6); alert({ toString: function () { return "obj"; } });
      same(__webTest.dialogs(), ["alert|undefined|", "confirm||", "prompt|null|", "prompt|5|6", "alert|obj|"], "arguments convert as in browsers");
      var threw = null;
      try { alert(Symbol("s")); } catch (e) { threw = e; }
      check(threw instanceof TypeError && __webTest.dialogs().length === 0, "a Symbol message throws a TypeError, as in browsers");
    },
  },
  {
    name: "dialogs block JS: timers, promises and fetch wait",
    // its interval runs until the next step clears it: settled once the held calls ran and the interval ticked again
    drain: function () { return S.dialogLog.indexOf("fetch") > 1 && S.dialogLog.indexOf("timeout") > 1 && S.dialogTicks && S.dialogTicks() > 0; },
    run() {
      var log = (S.dialogLog = []);
      setTimeout(function () { log.push("timeout"); }, 0);
      Promise.resolve().then(function () { log.push("microtask"); });
      fetch("/json").then(function () { log.push("fetch"); }, function (e) { log.push("fetch failed " + e); });
      var ticks = 0;
      S.dialogInterval = setInterval(function () { ticks++; }, 5);
      // the user reads it for 150 ms: the timer, the interval and the response come due meanwhile
      __webTest.answerDialogs(JSON.stringify([""]), 150);
      log.push("before");
      alert("blocking");
      log.push("after, ticks " + ticks);
      S.dialogTicks = function () { return ticks; };
    },
  },
  {
    name: "dialogs block JS: held calls ran after, in order",
    run() {
      clearInterval(S.dialogInterval);
      // (the fetch's place against the timer is the host's: both came due during the dialog; checked below on its own)
      same(S.dialogLog.filter(function (l) { return l !== "fetch"; }).slice(0, 4), ["before", "after, ticks 0", "microtask", "timeout"], "nothing ran while the dialog was open; then microtasks, then the timer");
      check(S.dialogLog.indexOf("fetch") > 1, "the fetch callback ran after the dialog (after \"after, ticks 0\"): " + S.dialogLog.join(" > "));
      check(S.dialogTicks() > 0, "the interval ticks again after the dialog: " + S.dialogTicks());
    },
  },
  {
    name: "dialogs: a timer held during one dialog opens the next, which blocks too",
    run() {
      var log = (S.chainLog = []);
      __webTest.answerDialogs(JSON.stringify(["", null]), 30); // Close, then Cancel
      setTimeout(function () { log.push("timer"); log.push("confirm " + confirm("second")); log.push("after second"); }, 0);
      setTimeout(function () { log.push("later timer"); }, 5); // due during the first dialog, held behind the first timer
      alert("first");
      log.push("after first");
    },
  },
  {
    name: "dialogs: the chained dialog blocked, and the call held behind it waited",
    run() {
      same(S.chainLog, ["after first", "timer", "confirm false", "after second", "later timer"], "held calls replay in order, the second dialog blocks them too");
      same(__webTest.dialogs().slice(-2), ["alert|first|", "confirm|second|"], "both dialogs shown");
    },
  },
  {
    // last: the environment keeps `posture` once set (setEnv merges)
    name: "foldables: viewport segments and the device posture only where the shell reports them (Android), as Chromium",
    run() {
      var m = function (q) { return matchMedia(q).matches; };
      check(window.viewport === undefined && navigator.devicePosture === undefined, "iOS (no posture in env): no window.viewport, no navigator.devicePosture (Safari)");
      check(!m("(horizontal-viewport-segments: 1)") && !m("(device-posture: continuous)"), "and the media features are unknown (false)");
      __webTest.setEnv(JSON.stringify({ posture: "continuous", width: 852, height: 795, scale: 2.4375 }));
      __webTest.emit("env", env({ posture: "continuous", width: 852, height: 795, scale: 2.4375 }));
      var s = window.viewport.segments;
      check(s.length === 1 && s[0].x === 0 && s[0].width === 852 && s[0].height === 795, "one segment, the whole viewport, while nothing splits it");
      check(m("(horizontal-viewport-segments: 1)") && m("(vertical-viewport-segments: 1)") && !m("(horizontal-viewport-segments: 2)"), "1 × 1 segments");
      check(navigator.devicePosture.type === "continuous" && m("(device-posture: continuous)"), "posture continuous");
      var events = [];
      navigator.devicePosture.addEventListener("change", function () { events.push(navigator.devicePosture.type); });
      var two = matchMedia("(horizontal-viewport-segments: 2)");
      two.addEventListener("change", function (e) { events.push("two:" + e.matches); });
      var book = { posture: "folded", width: 852, height: 795, scale: 2.4375, segments: [[0, 0, 426, 795], [426, 0, 426, 795]] };
      __webTest.setEnv(JSON.stringify(book));
      __webTest.emit("env", env(book));
      s = window.viewport.segments;
      check(s.length === 2 && s[1].x === 426 && s[1].left === 426 && s[1].right === 852 && s[0].bottom === 795, "book posture: two segments side by side");
      check(m("(horizontal-viewport-segments: 2)") && m("(min-horizontal-viewport-segments: 2)") && m("(vertical-viewport-segments: 1)"), "2 × 1");
      same(events, ["folded", "two:true"], "devicePosture change, then the media list's change");
      check(innerWidth === 852, "innerWidth whole CSS px");
      __webTest.setEnv(JSON.stringify({ width: 851.6923076923077 }));
      __webTest.emit("env", env({ posture: "folded", width: 851.6923076923077, height: 795, scale: 2.4375, segments: book.segments }));
      check(innerWidth === 851 && innerHeight === 795 && matchMedia("(max-width: 851.7px)").matches, "a fractional viewport: innerWidth 851 (Chrome 145 on the Fold, 2076 px at 2.4375), media queries see 851.69");
      // Blink's AdjustInt of the device px, not the CSS width's floor: 2152 × 1617 px at 2.4375 = 882.87 × 663.38 CSS px
      // is 883 × 663 in Chrome 145 on the Fold AVD (unfolded landscape; the floor gives 882)
      var land = { posture: "continuous", width: 2152 / 2.4375, height: 1617 / 2.4375, scale: 2.4375, segments: null };
      __webTest.setEnv(JSON.stringify(land));
      __webTest.emit("env", env(land));
      check(innerWidth === 883 && innerHeight === 663 && matchMedia("(max-width: 882.9px)").matches, "2152 × 1617 px at 2.4375: innerWidth × innerHeight 883 × 663 (Chrome 145 on the Fold AVD: Blink's AdjustInt), got " + innerWidth + " × " + innerHeight);
      check(window.viewport.segments[0].width === 883 && window.viewport.segments[0].height === 664, "and its one segment 883 × 664 (Chrome 145)");
      var flat = { posture: "continuous", width: 443.0769230769231, height: 851.2820512820513, scale: 2.4375, segments: null };
      __webTest.setEnv(JSON.stringify(flat));
      __webTest.emit("env", env(flat));
      s = window.viewport.segments;
      check(s.length === 1 && s[0].width === 444 && s[0].height === 852 && innerWidth === 443 && innerHeight === 851, "one segment of a fractional viewport: whole CSS px rounded up (Chrome 145: 444 × 852 with innerWidth × innerHeight 443 × 851)");
    },
  },
  {
    name: "TransformStream, WritableStream, pipeThrough/pipeTo, TextDecoderStream (the AI SDK's chat transport), BroadcastChannel",
    run() {
      // eventsource-parser's shape: a class that extends TransformStream, its parser made in start()
      class Lines extends TransformStream {
        constructor() {
          let buf = "";
          super({
            start(c) { S.started = typeof c.enqueue; },
            transform(chunk, c) { buf += chunk; const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(function (p) { c.enqueue(p.toUpperCase()); }); },
            flush(c) { if (buf) c.enqueue(buf.toUpperCase()); },
          });
        }
      }
      check(S.started === undefined, "nothing ran yet");
      var body = new Response(new TextEncoder().encode("data: é\ndata: b\nlast")).body;
      var lines = body.pipeThrough(new TextDecoderStream()).pipeThrough(new Lines());
      check(S.started === "function" && lines instanceof ReadableStream, "start() runs in the constructor; pipeThrough returns the readable side");
      resolves((async function () { var out = []; for await (const l of lines) out.push(l); return out; })(), "lines");
      var written = [];
      var sink = new WritableStream({ write: function (c) { return new Promise(function (r) { setTimeout(function () { written.push(c); r(); }, 1); }); }, close: function () { written.push("closed"); } });
      resolves(ReadableStream.from(["a", "b", "c"]).pipeTo(sink).then(function () { return written; }), "piped");
      var failing = new WritableStream({ write: function () { throw new Error("sink broke"); } });
      rejects(ReadableStream.from(["x"]).pipeTo(failing), "pipeFailed");
      resolves(new Response("hé").body.pipeThrough(new TextEncoderStream().readable ? new TextDecoderStream() : null).getReader().read(), "decoded");
      var a = new BroadcastChannel("nn"), b = new BroadcastChannel("nn"), other = new BroadcastChannel("else");
      S.channel = [];
      b.onmessage = function (e) { S.channel.push("b:" + e.data.n); };
      a.addEventListener("message", function () { S.channel.push("a (sender)"); });
      other.onmessage = function () { S.channel.push("other"); };
      a.postMessage({ n: 1 });
      check(S.channel.length === 0, "delivered asynchronously");
    },
  },
  {
    name: "streams and channels settled",
    run() {
      same(S.lines, ["DATA: É", "DATA: B", "LAST"], "decoded, transformed, flushed");
      same(S.piped, ["a", "b", "c", "closed"], "pipeTo writes in order, then closes");
      check(S.pipeFailed && S.pipeFailed.error && S.pipeFailed.error.message === "sink broke", "a failing sink rejects pipeTo");
      check(S.decoded && S.decoded.value === "hé", "TextDecoderStream: " + JSON.stringify(S.decoded));
      same(S.channel, ["b:1"], "BroadcastChannel: the other channel of the name, not the sender or another name");
    },
  },
  {
    name: "window.Image: load and error as tasks, natural sizes (Radix Avatar's preload)",
    run() {
      S.img = [];
      function preload(src) {
        var img = new window.Image();
        var at = function (e) { return e + " " + img.complete + " " + img.naturalWidth + "x" + img.naturalHeight; };
        img.onload = function () { S.img.push(at(src + " onload")); };
        img.addEventListener("load", function () { S.img.push(at(src + " load")); });
        img.addEventListener("error", function () { S.img.push(at(src + " error")); });
        img.onerror = function () { S.img.push(at(src + " onerror")); };
        img.src = src;
        S.img.push(at(src + " set"));
        return img;
      }
      S.ok = preload("/image.png");
      S.missing = preload("/status/404");
      check(S.ok instanceof Image && S.ok.tagName === "IMG" && S.ok.src === location.origin + "/image.png", "an HTMLImageElement; src resolved: " + S.ok.src);
      var empty = new Image(10);
      check(empty.complete && empty.src === "" && empty.width === 10 && empty.height === 0, "no src: complete; width from the constructor");
      S.decoded = S.ok.decode().then(function () { return "decoded " + S.ok.naturalWidth; });
      resolves(S.decoded, "decode");
      check(typeof Image === "function" && new Image() instanceof Image, "Image is a constructor");
    },
  },
  {
    name: "window.Image settled; a loaded picture is available at once",
    run() {
      var of = function (src) { return S.img.filter(function (l) { return l.indexOf(src + " ") === 0; }); };
      same(of("/image.png"), ["/image.png set false 0x0", "/image.png onload true 3x2", "/image.png load true 3x2"],
        "onload in its registration order (before the listener added after it), complete and natural sizes as Chrome");
      same(of("/status/404"), ["/status/404 set false 0x0", "/status/404 error true 0x0", "/status/404 onerror true 0x0"], "a 404: error, complete, 0x0");
      check(S.img.slice(0, 2).join() === "/image.png set false 0x0,/status/404 set false 0x0", "both events after the script (tasks)");
      check(S.decode === "decoded 3", "decode() resolves once loaded: " + S.decode);
      var again = new Image();
      again.onload = function () { S.again = "load " + again.naturalWidth; };
      again.src = "/image.png";
      check(again.complete && again.naturalWidth === 3 && again.naturalHeight === 2, "the list of available images: complete when src is set");
      check(S.again === undefined, "its load event is still a task");
      var blank = new Image();
      blank.onerror = function () { S.blank = "error " + blank.complete; };
      blank.src = "";
      S.keep = setTimeout(function () {}, 20);
    },
  },
  {
    name: "window.Image: the available picture's load, an empty src's error",
    run() {
      check(S.again === "load 3", "load after a task: " + S.again);
      check(S.blank === "error true", "src \"\" fires error: " + S.blank);
    },
  },
  {
    name: "FileReader and URL.createObjectURL (an upload form's preview)",
    run() {
      var blob = new Blob(["hi there"], { type: "text/plain" }), events = [];
      var r = new FileReader();
      r.onload = function (e) { events.push("onload " + e.loaded); };
      ["loadstart", "progress", "load", "loadend"].forEach(function (t) {
        r.addEventListener(t, function (e) { events.push(t + " " + r.readyState + " " + e.loaded + "/" + e.total + " " + e.lengthComputable + " " + (r.result === null ? "null" : "set")); });
      });
      r.readAsDataURL(blob);
      S.reader = { r: r, events: events };
      check(r.readyState === FileReader.LOADING && r.result === null, "reading: LOADING, no result yet");
      var busy = false;
      try { r.readAsText(blob); } catch (e) { busy = e.name === "InvalidStateError"; }
      check(busy, "a second read while one runs: InvalidStateError");
      var t = new FileReader(); t.readAsText(new Blob(["h\u00e9llo"])); S.text = t;
      var a = new FileReader(); a.readAsArrayBuffer(new Blob([new Uint8Array([1, 2, 3])])); S.buffer = a;
      var url = URL.createObjectURL(blob);
      S.url = url;
      check(/^blob:[^/]+.*\/[0-9a-f-]{36}$/.test(url), "an object URL: " + url);
      check(URL.createObjectURL(blob) !== url, "a new URL each call");
      var threw = false;
      try { URL.createObjectURL("x"); } catch (e) { threw = e instanceof TypeError; }
      check(threw, "createObjectURL of a non-Blob: TypeError");
      URL.revokeObjectURL(url);
      URL.revokeObjectURL("blob:never-made");
    },
  },
  {
    name: "FileReader: results and events",
    run() {
      var r = S.reader.r;
      check(r.readyState === FileReader.DONE && r.result === "data:text/plain;base64,aGkgdGhlcmU=", "readAsDataURL: " + r.result);
      // Chrome: loadstart 1 0/8 true null | progress 1 8/8 true null | load 2 8/8 true set | loadend 2 8/8 true set
      same(S.reader.events, ["loadstart 1 0/8 true null", "progress 1 8/8 true null", "onload 8", "load 2 8/8 true set", "loadend 2 8/8 true set"],
        "events in order as Chrome's: progress while LOADING with no result, totals the Blob's size");
      check(S.text.result === "h\u00e9llo", "readAsText (UTF-8): " + S.text.result);
      check(S.buffer.result instanceof ArrayBuffer && new Uint8Array(S.buffer.result).join() === "1,2,3", "readAsArrayBuffer");
    },
  },
  {
    name: "fetch() and XMLHttpRequest of an object URL (blob:), as Chrome",
    run() {
      var text = new Blob(["hello blob"], { type: "text/plain" }), u = URL.createObjectURL(text);
      var bin = URL.createObjectURL(new Blob([new Uint8Array([0, 1, 255])]));
      var hdrs = function (r) { var out = []; r.headers.forEach(function (v, k) { out.push(k + "=" + v); }); return out.join(" "); };
      var fails = function (p, key) { resolves(p.then(function () { return "resolved"; }, function (e) { return e.name + ": " + e.message; }), key); };
      resolves(fetch(u).then(function (r) {
        return r.text().then(function (t) { return [r.status, r.statusText, r.ok, r.type, r.url === u, hdrs(r), t].join(" | "); });
      }), "blobText");
      resolves(fetch(u + "#frag").then(function (r) { return r.url === u; }), "blobFragment");
      resolves(fetch(bin).then(function (r) {
        return r.arrayBuffer().then(function (a) { return [r.headers.has("content-type"), r.headers.get("content-type"), r.headers.get("content-length"), new Uint8Array(a).join()].join(" | "); });
      }), "blobBytes");
      resolves(fetch(u).then(function (r) { return r.blob(); }).then(function (b) { return b.type + " " + b.size; }), "blobBlob");
      fails(fetch(u, { method: "POST", body: "x" }), "blobPost");
      resolves(Promise.all(["bytes=1-3", "bytes=7-", "bytes=-2", "bytes=8-99"].map(function (h) {
        return fetch(u, { headers: { Range: h } }).then(function (r) { return r.text().then(function (t) { return r.status + " " + r.statusText + " " + r.headers.get("content-range") + " " + r.headers.get("content-length") + " " + t; }); });
      })), "blobRange");
      fails(fetch(u, { headers: { Range: "bytes=10-" } }), "blobRangeBad");
      resolves(new Promise(function (resolve) {
        var x = new XMLHttpRequest();
        x.open("GET", u);
        x.responseType = "blob";
        x.onload = function () { x.response.text().then(function (t) { resolve([x.status, x.getResponseHeader("content-type"), x.response.type, t].join(" | ")); }); };
        x.onerror = function () { resolve("error"); };
        x.send();
      }), "blobXHR");
      var late = URL.createObjectURL(new Blob(["late"]));
      resolves(fetch(late).then(function (r) { return r.text(); }), "blobLate");
      URL.revokeObjectURL(late); // after fetch() started: the URL was resolved then (Chrome)
      var gone = URL.createObjectURL(text);
      URL.revokeObjectURL(gone);
      fails(fetch(gone), "blobRevoked");
      fails(fetch("blob:never-made"), "blobUnknown");
    },
  },
  {
    name: "fetch(blob:): results",
    run() {
      // Chrome 158 (the probe): 200 | OK | true | basic | true | content-length=10 content-type=text/plain | hello blob
      check(S.blobText === "200 | OK | true | basic | true | content-length=10 content-type=text/plain | hello blob", "a Blob's response: " + JSON.stringify(S.blobText));
      check(S.blobFragment === true, "the fragment dropped from the URL: " + JSON.stringify(S.blobFragment));
      check(S.blobBytes === "true |  | 3 | 0,1,255", "no type: an empty Content-Type, the bytes: " + JSON.stringify(S.blobBytes));
      check(S.blobBlob === "text/plain 10", "r.blob() keeps the type: " + JSON.stringify(S.blobBlob));
      check(S.blobPost === "TypeError: Failed to fetch", "POST: network error: " + JSON.stringify(S.blobPost));
      // Chrome 158: 206 (statusText "OK") with Content-Range; a start past the end: network error
      same(S.blobRange, ["206 OK bytes 1-3/10 3 ell", "206 OK bytes 7-9/10 3 lob", "206 OK bytes 8-9/10 2 ob", "206 OK bytes 8-9/10 2 ob"], "Range");
      check(S.blobRangeBad === "TypeError: Failed to fetch", "a Range past the end: " + JSON.stringify(S.blobRangeBad));
      check(S.blobXHR === "200 | text/plain | text/plain | hello blob", "XMLHttpRequest (responseType blob): " + JSON.stringify(S.blobXHR));
      check(S.blobLate === "late", "revoked after fetch() started: still read: " + JSON.stringify(S.blobLate));
      check(S.blobRevoked === "TypeError: Failed to fetch", "a revoked URL: TypeError: " + JSON.stringify(S.blobRevoked));
      check(S.blobUnknown === "TypeError: Failed to fetch", "an unknown URL: TypeError: " + JSON.stringify(S.blobUnknown));
    },
  },
];

// The Navigation API (web/navigation.js over the real NNNavigateGuard.swift, NNRouter's rules: design A of
// juno-gap-intercept-back): Chrome 157's 13 cases (the probe's /edit
// listener) replayed: the page left or kept, what the listener saw, the confirm() answers. "ui" is the system's back
// (the iOS back swipe, Android's Back: Chrome's Back button), "script" history.back(). A click (the Link's, the field's,
// Save's) is a user activation. Each case is two steps per back: the event is a task, the next step reads its outcome.
(function () {
  var C = function (name, open, field, save, ask, backs, path, seen, dialogs) {
    return { name: name, click: open === "click" || field || save, dirty: !save, ask: ask, backs: backs, path: path, seen: seen, dialogs: dialogs || [] };
  };
  var ev = function (c, u, p) { return "navigate traverse cancelable=" + c + " userInitiated=" + u + " prevented=" + p; };
  var CASES = [
    C("browserBack, no activation on /edit", "click", false, false, null, ["ui"], "/edit", [ev(true, true, true)]),
    C("browserBack after a click in the field", "click", true, false, null, ["ui"], "/edit", [ev(true, true, true)]),
    C("history.back() after a click in the field", "click", true, false, null, ["script"], "/edit", [ev(true, false, true)]),
    C("browserBack after Save (not dirty)", "click", true, true, null, ["ui"], "/", [ev(true, true, false)]),
    C("browserBack twice after a click in the field", "click", true, false, null, ["ui", "ui"], "/", [ev(true, true, true), ev(false, true, false)]),
    C("ask: browserBack after a click, Cancel", "click", true, false, false, ["ui"], "/edit", [ev(true, true, true)], ["Cancel"]),
    C("ask: browserBack after a click, OK", "click", true, false, true, ["ui"], "/", [ev(true, true, false)], ["OK"]),
    C("ask: history.back(), no activation at all, Cancel", "script", false, false, false, ["script"], "/edit", [ev(true, false, true)], ["Cancel"]),
    C("no activation at all: browserBack", "script", false, false, null, ["ui"], "/", [ev(false, true, false)]),
    C("no activation at all: history.back()", "script", false, false, null, ["script"], "/edit", [ev(true, false, true)]),
    C("no activation at all: history.back() twice", "script", false, false, null, ["script", "script"], "/edit", [ev(true, false, true), ev(true, false, true)]),
    C("after a click: history.back() then browserBack", "click", true, false, null, ["script", "ui"], "/", [ev(true, false, true), ev(false, true, false)]),
    C("after a click: browserBack then history.back()", "click", true, false, null, ["ui", "script"], "/edit", [ev(true, true, true), ev(true, false, true)]),
    // natively: the lift of a back swipe the page cancelled is no activation (the next swipe leaves); a tap is one
    C("native: a cancelled swipe's lift, then a swipe", "click", true, false, null, ["swipe", "lift", "swipe"], "/", [ev(true, true, true), ev(false, true, false)]),
    C("native: a cancelled swipe, a tap, a swipe", "click", true, false, null, ["swipe", "lift", "tap", "swipe"], "/edit", [ev(true, true, true), ev(true, true, true)]),
    // a modal route's sheet dragged down (a UI traversal; NNRouter.modalDismissAttempted): a drag's lift (a touch that
    // moved) is no activation, so the second drag leaves; a scroll after the tap keeps the tap's
    C("native: a sheet drag, its lift, a drag", "click", true, false, null, ["ui", "drag", "ui", "drag"], "/", [ev(true, true, true), ev(false, true, false)]),
    C("native: a tap, a scroll, a sheet drag", "click", true, false, null, ["drag", "ui"], "/edit", [ev(true, true, true)]),
  ];
  var cur;
  var onNavigate = function (e) {
    var keep = cur.dirty && e.navigationType === "traverse" && e.cancelable;
    if (keep && cur.ask !== null) keep = !confirm("Discard your edits?");
    cur.log.push(ev(e.cancelable, e.userInitiated, keep));
    cur.events.push(e);
    if (keep) e.preventDefault();
  };
  var back = function (b) {
    if (b === "ui" || b === "swipe") __webTest.uiBack(b === "swipe");
    else if (b === "script") history.back();
    else if (b === "drag") __webTest.drag(); // (a touch that moved lifted: no activation)
    else __webTest.tap(); // ("lift" and "tap": a touch lifted; after a swipe's own lift none)
  };
  var path = function () { return __webTest.depth() > 1 ? "/edit" : "/"; };
  globalThis.__scenario.push({
    name: "Navigation API: the globals",
    run() {
      check(typeof navigation === "object" && navigation instanceof EventTarget && typeof NavigateEvent === "function" && "navigation" in globalThis,
        "window.navigation is an EventTarget (natively it was undefined: juno-gaps-sweep /nav)");
      check(Object.prototype.toString.call(navigation) === "[object Navigation]" && navigation.currentEntry.url === location.href, "currentEntry.url is location.href");
      var e = new NavigateEvent("navigate", { navigationType: "traverse", cancelable: true });
      e.preventDefault();
      check(e.defaultPrevented && e.navigationType === "traverse" && e.canIntercept === false && e.signal instanceof AbortSignal, "NavigateEvent");
      try { e.intercept(); check(false, "intercept"); } catch (x) { check(x.name === "SecurityError", "intercept() throws (canIntercept false)"); }
    },
  });
  CASES.forEach(function (c) {
    var steps = [];
    c.backs.forEach(function (b, i) {
      steps.push({
        name: "Navigation API: " + c.name + " (" + b + ")",
        run() {
          if (i === 0) {
            __webTest.newDocument();
            cur = { dirty: c.dirty, ask: c.ask, log: [], events: [], dialogs: [] };
            navigation.addEventListener("navigate", onNavigate);
            if (c.click) __webTest.tap();
            if (c.ask !== null) __webTest.answerDialogs(JSON.stringify(c.backs.map(function () { return c.ask ? "" : null; })), 20);
          }
          if (path() === "/edit") back(b);
        },
      });
    });
    steps.push({
      name: "Navigation API: " + c.name,
      run() {
        same(cur.log, c.seen, c.name + ": the listener saw");
        check(path() === c.path, c.name + ": ends on " + c.path + ", is on " + path() + " (" + __webTest.navigateLog().join("; ") + ")");
        var dialogs = __webTest.dialogs();
        same(dialogs.map(function () { return c.ask ? "OK" : "Cancel"; }), c.dialogs, c.name + ": confirm() shown and waited for");
        check(cur.events.every(function (e) { return e.isTrusted && e.destination.url === location.origin + "/"; }), c.name + ": trusted, destination /");
        navigation.removeEventListener("navigate", onNavigate);
      },
    });
    Array.prototype.push.apply(globalThis.__scenario, steps);
  });
  globalThis.__scenario.push({
    name: "Navigation API: listeners belong to their page",
    run() {
      __webTest.newDocument();
      S.navSeen = [];
      var a = function (e) { S.navSeen.push("edit"); e.preventDefault(); };
      navigation.addEventListener("navigate", a);
      __webTest.emit("route", JSON.stringify({ screen: 9, route: "/other", depth: 3, pop: false }));
      __webTest.pushPage();
      history.back(); // from the page above /edit: its own listeners only (none): it goes
    },
  });
  globalThis.__scenario.push({
    name: "Navigation API: listeners belong to their page (result)",
    run() {
      check(S.navSeen.length === 0 && __webTest.depth() === 2, "a page pushed over /edit goes back without asking /edit's listener: " + __webTest.navigateLog().join("; "));
      var once = function () { S.navSeen.push("once"); };
      navigation.addEventListener("navigate", once, { once: true });
      navigation.onnavigate = function (e) { S.navSeen.push("handler " + e.cancelable); };
      history.back();
    },
  });
  globalThis.__scenario.push({
    name: "Navigation API: once, onnavigate",
    run() {
      same(S.navSeen, ["edit", "once", "handler true"], "the page's listeners in order (once, onnavigate), prevented: it stays");
      check(__webTest.depth() === 2, "kept");
      var listens = __webTest.navigateLog().filter(function (l) { return /^listen \d+ true$/.test(l); });
      check(listens.length === 3 && new Set(listens).size === 3, "a token per listener: " + listens.join());
    },
  });
})();
