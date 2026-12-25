// The minimum Web-ish globals React 19.3 + scheduler 0.28 need inside a bare JavaScriptCore context (which only
// ships ECMAScript built-ins and a console that prints nowhere). Must be the bundle's first module: scheduler
// captures setTimeout/clearTimeout/setImmediate when it initializes.
//
// Installed by native before the bundle is evaluated:
//   __nnHost.setTimer(id, ms)   call __nnFireTimer(id) after ms on the JS thread (ms <= 0: next run-loop turn)
//   __nnHost.clearTimer(id)
//   __nnHost.now()              monotonic ms
//   __nnHost.log(level, msg)    0 log, 1 info, 2 warn, 3 error, 4 debug
// Timer callbacks stay in JS, so native never retains a JSValue (no retain cycles).
(function (g) {
  var host = g.__nnHost;
  if (!host) throw new Error("next-native: __nnHost missing");

  // setTimeout/setInterval/setImmediate share one id space
  var timers = new Map();
  var nextId = 1;
  function add(fn, ms, args, repeat) {
    if (typeof fn !== "function") return 0; // the string-eval form is not supported
    var id = nextId++;
    ms = +ms | 0; // WebIDL long (ToInt32, as Chrome): Infinity, NaN and 2^31 fire at once, 1.7 waits 1 ms
    if (ms < 0) ms = 0;
    timers.set(id, { fn: fn, args: args, ms: ms, repeat: repeat });
    host.setTimer(id, ms);
    return id;
  }
  function clear(id) {
    if (timers.delete(id)) host.clearTimer(id);
  }
  g.__nnFireTimer = function (id) {
    var t = timers.get(id);
    if (!t) return;
    if (t.repeat) host.setTimer(id, t.ms);
    else timers.delete(id);
    t.fn.apply(undefined, t.args);
  };
  g.setTimeout = function (fn, ms) { return add(fn, ms, Array.prototype.slice.call(arguments, 2), false); };
  g.setInterval = function (fn, ms) { return add(fn, ms, Array.prototype.slice.call(arguments, 2), true); };
  // scheduler prefers setImmediate over MessageChannel over setTimeout(0)
  g.setImmediate = function (fn) { return add(fn, 0, Array.prototype.slice.call(arguments, 1), false); };
  g.clearTimeout = g.clearInterval = g.clearImmediate = clear;
  // `x instanceof HTMLElement` & co. in native islands test against `__nnDomClass("HTMLElement")` (dom.ts
  // domInstanceofChecks); forms.js answers for the elements islands render. Until it is installed nothing is a DOM node.
  var notDom = function NotDom() {};
  g.__nnDomClass = function () { return notDom; };

  // JSC drains its microtask queue when the outermost native->JS call returns
  if (typeof g.queueMicrotask !== "function") {
    var resolved = Promise.resolve();
    g.queueMicrotask = function (cb) {
      resolved.then(cb).catch(function (e) { g.reportError(e); });
    };
  }

  if (typeof g.performance !== "object") {
    var now = host.now;
    g.performance = { now: function () { return now(); }, timeOrigin: Date.now() - now() };
  }

  // JSC's built-in console only reaches Web Inspector
  function fmt(a) {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack ? a.name + ": " + a.message + "\n" + a.stack : String(a);
    try { return JSON.stringify(a); } catch (_) { return String(a); }
  }
  function logger(level) {
    return function () {
      var s = "";
      for (var i = 0; i < arguments.length; i++) s += (i ? " " : "") + fmt(arguments[i]);
      host.log(level, s);
    };
  }
  var c = {};
  c.log = logger(0); c.info = logger(1); c.warn = logger(2); c.error = logger(3);
  c.debug = c.trace = logger(4);
  c.group = c.groupCollapsed = c.log; c.groupEnd = function () {};
  c.time = c.timeEnd = c.timeLog = c.table = c.dir = c.count = c.assert = function () {};
  g.console = c;

  const seen = new Set();
  g.__nnCompatibility = function (hints) {
    for (const { module, owner, reason, fix } of hints) {
      const key = module + "\n" + owner + "\n" + reason;
      if (seen.has(key)) continue;
      seen.add(key);
      c.warn(process.env.NODE_ENV === "production"
        ? JSON.stringify({ event: "next-native.compatibility", module, owner, reason, fix })
        : "[native compatibility] " + owner + " (" + module + ") " + reason + " " + fix);
    }
  };

  // react/react-reconciler report errors through reportError (falling back to window.ErrorEvent)
  if (typeof g.reportError !== "function") {
    g.reportError = function (e) { c.error("[uncaught]", e); };
  }

  // Bundler `define` replaces process.env.NODE_ENV statically; this object only exists for libraries that probe
  // `typeof process`. `window` and the other web APIs come from web/index.js; never define `document`: libraries
  // would take that as a DOM and call DOM APIs.
  if (typeof g.process === "undefined") g.process = { env: { NODE_ENV: process.env.NODE_ENV } };
})(globalThis);
