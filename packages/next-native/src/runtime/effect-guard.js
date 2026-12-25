// React's effect hooks for the modules whose components render no element of their own and reach the DOM only from
// their effects (a root layout's analytics provider: Clarity's snippet, a <script> into <head>; compiler/dom-exports.ts
// hostlessEffects, islands.ts effectGuards). They stay native around their children instead of a web island that
// would take the whole page; their effects run as in Chrome against what islands have (document-lite, listeners,
// storage). Skip only a DOM gap raised by this runtime. Rethrow application errors unchanged.
//
// Guard a listener or promise callback registered during the effect, too. A promise callback's throw still
// rejects its promise. If no one handles it, __nnGuardedThrow recognizes the exact DOM error object even
// after another effect ran. Hermes resumes through Promise.prototype.then. JavaScriptCore bypasses it,
// so the compiler lowers awaits in the guarded files on iOS (app-babel.ts).
import { isOurs, observeDomGaps } from "./dom-errors.js";
import { current, run } from "./effect-scope.js";

const g = globalThis;
const warned = new Set();
const owner = new WeakMap(); // runtime DOM error → the guarded file that reached it

// `what` threw: "an effect", "a listener of its effect", "an async part of its effect (a promise nothing handled)"
function skipped(ctx, error, what = "an effect") {
  if (!isOurs(error)) throw error;
  if (warned.has(ctx.file)) return;
  warned.add(ctx.file);
  g.__nnCompatibility?.([{ module: ctx.file, owner: ctx.file, reason: what + " was skipped at a native DOM gap (" + ctx.apis + "). Provider initialization may be incomplete.",
    fix: "Use dom.browser for a non-visual SDK or a .native.tsx variant for a native effect." }]);
  if (process.env.NODE_ENV === "production") return;
  console.warn(`next-native: ${ctx.file}: ${what} threw natively and was skipped (Chrome runs it): ${String((error && error.message) || error).replace(/^next-native: /, "").split(/\. |\n/)[0]}. `
    + `Its component renders no element of its own and uses the DOM only in effects (${ctx.apis}), so it stays native around its children. `
    + "For a native version of the effect, add a .native.tsx variant beside the file.");
}

function guardedListener(fn) {
  const ctx = current;
  if (!ctx || typeof fn !== "function") return fn;
  return function (...args) {
    try { return run(ctx, fn, this, args); }
    catch (e) { skipped(ctx, e, "a listener of its effect"); return undefined; }
  };
}

// Even a non-strict bundle must invoke a Promise reaction with an undefined receiver.
const guardedCallback = (ctx, fn) => (typeof fn === "function" ? (value) => run(ctx, fn, undefined, [value]) : fn);

let installed = false;
function install() {
  installed = true;
  const P = Promise.prototype, then = P.then;
  // A method preserves the built-in name, length and non-constructibility.
  P.then = {
    then(onFulfilled, onRejected) {
      // A library may already wrap then. Preserve its argument count and any
      // extra metadata, including on the unguarded path used by the rest of the app.
      if (current) {
        if (arguments.length > 0) arguments[0] = guardedCallback(current, onFulfilled);
        if (arguments.length > 1) arguments[1] = guardedCallback(current, onRejected);
      }
      return Reflect.apply(then, this, arguments);
    },
  }.then;
  observeDomGaps((error) => { if (current) owner.set(error, current); });
  g.__nnGuardedThrow = (error) => {
    const ctx = owner.get(error);
    if (!ctx) return false;
    skipped(ctx, error, "an async part of its effect (a promise nothing handled)");
    return true;
  };
}

/** `use` (React's useEffect / useLayoutEffect / useInsertionEffect) whose callback and cleanup stop on a known DOM gap. */
export function guardEffect(use, file, apis) {
  const ctx = { file, apis, listener: guardedListener };
  return function guardedEffect(create, deps) {
    if (!installed) install();
    return use(() => {
      let cleanup;
      try { cleanup = run(ctx, create, undefined, []); } catch (e) { skipped(ctx, e); return undefined; }
      if (typeof cleanup !== "function") return cleanup;
      return () => { try { run(ctx, cleanup, undefined, []); } catch (e) { skipped(ctx, e); } };
    }, deps);
  };
}
