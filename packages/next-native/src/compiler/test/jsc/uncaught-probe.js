// What window's listeners see of errors no JS caught and promises nothing handled (web/window.js `__nnUncaught`; native:
// ios/Runtime/JS/Web/NNUncaught.swift, android nn_js_hermes.cpp). The same probe runs in Chrome
// ( records uncaught-chrome.json), in the JSC harness
// (web-api-surface.test.ts) and on devices (the probe app's /uncaught route). `start()`, then `log()` once `settled()`.
globalThis.__uncaughtProbe = (function () {
  var log = [], held, end = false;
  var name = function (v) { return v instanceof Error ? v.name + ": " + v.message : String(v); };
  var kind = function (e) { return Object.prototype.toString.call(e); };
  function start() {
    addEventListener("error", function (e) {
      log.push(["error", kind(e), e.message, name(e.error), typeof e.filename, e.lineno > 0, e.colno > 0, e.cancelable, e.isTrusted]);
    });
    onerror = function (message, source, line, column, error) {
      log.push(["onerror", message, name(error), typeof source, line > 0]);
      return name(error) === "Error: cancel me";
    };
    addEventListener("unhandledrejection", function (e) {
      log.push(["unhandledrejection", kind(e), name(e.reason), e.promise instanceof Promise, e.cancelable, e.isTrusted]);
      if (e.reason === "quiet") e.preventDefault();
    });
    onunhandledrejection = function (e) { log.push(["onunhandledrejection", name(e.reason)]); };
    addEventListener("rejectionhandled", function (e) { log.push(["rejectionhandled", kind(e), name(e.reason), e.promise === held, e.cancelable]); });
    setTimeout(function () { throw new Error("timer"); });
    setTimeout(function () { throw new Error("cancel me"); });
    setTimeout(function () { Promise.reject(new Error("rejected")); }, 10);
    setTimeout(function () { (async function () { throw new TypeError("async function"); })(); }, 20);
    setTimeout(function () { Promise.reject("quiet"); }, 30);
    setTimeout(function () { held = Promise.reject(new RangeError("handled later")); }, 40);
    setTimeout(function () { Promise.resolve().then(function () { throw new Error("in a then"); }); }, 50);
    setTimeout(function () { Promise.reject(new Error("caught in time")).catch(function () {}); }, 60);
    // (Hermes's tracker reports a RangeError / TypeError after 100 ms, other reasons after 2 s)
    setTimeout(function () { held.catch(function () {}); }, 500);
    setTimeout(function () { end = true; }, 3000);
  }
  return { start: start, settled: function () { return end; }, log: function () { return log.map(function (r) { return JSON.stringify(r); }).sort(); } };
})();
