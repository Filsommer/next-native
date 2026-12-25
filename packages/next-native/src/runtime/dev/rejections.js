// Dev islands bundles: unhandled promise rejections on a JavaScriptCore without the rejection callback (the engine
// tracks them itself where it has one: ios/Runtime/JS/Web/NNUncaught.swift sets `__nnHost.tracksRejections`; Hermes:
// android/runtime/js/engines/hermes/nn_js_hermes.cpp). Logged as `[unhandled rejection] …`; the
// dev shells forward them to Next's overlay as the browser's `unhandledrejection` event (NNDevErrorWeb). A lean
// tracker, as close to the browser's as JS can see:
//  * a promise made by then/catch/finally or Promise.reject that rejects and has no handler by the next task. Each gets
//    its own `constructor`, so `await p`, Promise.resolve(p) and Promise.all look its `then` up (the language skips the
//    lookup only for a plain Promise), which counts as a handler;
//  * the promise an event handler returns (an async onClick): nothing else can handle it (islands.js `react`).
// Not seen: an async function's promise that nothing awaits or chains, outside an event handler (the engine makes it
// without passing through JS).
const g = globalThis;
if (!g.HermesInternal && !g.__nnHost?.tracksRejections && typeof Promise === "function") {
  const P = Promise.prototype, then = P.then, reject = Promise.reject;
  const handled = new WeakSet(), MARK = {};
  const report = (e) => { if (!g.__nnGuardedThrow?.(e)) console.error("[unhandled rejection]", e); };
  const watch = (p) => {
    try { Object.defineProperty(p, "constructor", { value: MARK, configurable: true, writable: true }); } catch {}
    then.call(p, undefined, (e) => setTimeout(() => { if (!handled.has(p)) report(e); }, 0));
    return p;
  };
  P.then = function (onFulfilled, onRejected) {
    handled.add(this);
    return watch(then.call(this, onFulfilled, onRejected));
  };
  Promise.reject = function (e) {
    const p = reject.call(this, e);
    return this === Promise ? watch(p) : p;
  };
  g.__nnWatchRejection = (r) => {
    if (r instanceof Promise && r.constructor !== MARK) then.call(r, undefined, report);
  };
}
