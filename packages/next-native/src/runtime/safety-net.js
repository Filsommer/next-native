// Only an error created by the native DOM layer can trigger the island safety net.
// The compiler identifies required method calls. Feature detection and optional
// calls must leave no state that can affect another error.
// When (islands.js IslandBoundary): only while nothing of the island committed natively (its first render failed): no
// effect ran, no request left, no state to lose, and React may render a component any number of times before a commit.
// A failure after that (an effect, an update, an event) keeps the island's server children in its spot, is logged, and
// its next mount renders as a web island (the same JS run); dev records it (next-native.web-islands.json) so builds
// make it a web island from the start.
import { DOM_FIXES, domGap, isOurs } from "./dom-errors.js";

const g = globalThis;
// Release bundles read a bare `document` (beyond document-lite's members) as this global (compiler/islands.ts
// NO_DOCUMENT): next-native's own error, as dev's DOM trap throws (dev/dom-trap.js).
Object.defineProperty(g, "__nnNoDocument", { configurable: true, get() { throw domGap("next-native: `document` is not available in native client components. " + DOM_FIXES); } });
// The build's render pass excludes calls to native stand-ins in the same task.
let run = 0, ending = false;
const ended = () => { run++; ending = false; };
const now = () => { if (!ending) { ending = true; queueMicrotask(ended); } return run; };
g.__nnSafetyRun = now; // (the build's render pass: which run its stand-in host answered in, compiler/render-pass.ts)

// Keep identity private. Checking arbitrary objects for DOM-shaped properties
// would run user getters or Proxy traps before the real method lookup.
const receivers = new WeakMap();
export function registerDOMReceiver(obj, name) { receivers.set(obj, name); }

// A required call becomes __nnDOMCall(receiver, "animate", "*").animate(args).
// Only substitute a missing method on a known native receiver. Throw inside
// the call, after the arguments have run. If they throw, that is the app's error.
g.__nnDOMCall = (receiver, name, tags) => {
  const tag = receivers.get(receiver);
  if (!tag || name in receiver) return receiver;
  const list = tags.split(" ");
  if (!list.includes(tag) && !(tag !== "#document" && list.includes("*"))) return receiver;
  return { [name]() {
    const kind = tag === "#document" ? "document" : "element";
    throw domGap("next-native: read `" + kind + "." + name + "`, which native islands lack, then called it", TypeError);
  } };
};

const thrownAt = new WeakMap(); // error → the run an island's boundary first saw it in
/** Called from an island boundary's getDerivedStateFromError (static: the error only). */
export function seen(error) {
  if (error && typeof error === "object" && !thrownAt.has(error)) thrownAt.set(error, now());
}
/** Only the error object the DOM layer created establishes a gap. */
export function gapReason(error) {
  if (!isOurs(error) || String(error.digest).startsWith("NEXT_")) return null;
  return String(error.message).replace(/^next-native: /, "").split(/\. |\n/)[0];
}

// What fell back this run (key → why, the run its error was thrown in), for the count and once-per-component logs.
const fell = new Map();
const shown = new Set(); // module#export of every island mounted this run (islands.js)
export const mounted = (key) => { shown.add(key); };
/** Logs a fallback once per component, with how many of the run's client components did. The line's start is what the
 *  dev shells show on screen ("Needs a DOM", NNDevClient) and what the companion records (dev/companion.ts). */
export function report(key, why, how, error) {
  if (fell.has(key)) return;
  fell.set(key, { why, at: thrownAt.get(error) });
  if (process.env.NODE_ENV === "production") g.__nnCompatibility?.([{ module: key.split("#")[0], owner: key, reason: "next-native: client component " + key.replace(/^\[project\]\//, "") + " needs a DOM (" + why + "); safety net: " + how + ".",
    fix: 'Use "use web" or a .native.tsx variant.' }]);
  if (process.env.NODE_ENV === "production" && g.__nnCompatibility) return;
  console.warn("next-native: client component " + key.replace(/^\[project\]\//, "") + " needs a DOM (" + why + "); safety net: " + how + " ("
    + fell.size + " of " + Math.max(shown.size, fell.size) + " client components this run). "
    + (process.env.NODE_ENV !== "production" ? "next-native dev records it in next-native.web-islands.json, so builds render it as a web island from the start. "
      : "next-native dev and build find it before a release (next-native check lists them). ")
    + "To keep it native: a .native.tsx variant beside it, or another library through \"aliases\" in next-native.config.json.");
}
/** What fell back this run (diagnostics, tests). */
g.__nnSafetyNet = () => JSON.stringify({ islands: shown.size, fell: [...fell].map(([key, f]) => ({ key, ...f })) });
