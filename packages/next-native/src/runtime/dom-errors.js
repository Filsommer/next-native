// Errors of client components that reached for a DOM (SPEC §12): what the fix is, and how to recognize them.
export const DOM_FIXES = 'Client components run natively without a DOM. Fix: add "use web" to the component\'s file '
  + "(it then renders in a WKWebView), add a .native.tsx variant beside it, or replace the library through "
  + '"aliases" in next-native.config.json.';

// exact-rules: an error is a DOM gap by where it came from, never by what its message mentions (an app's own
// `new Error("document not ready")` shows global-error.js, as on the web). Two sources:
// 1. next-native's DOM layer: every throw for a member islands lack goes through domGap(), which keeps the error in a
// set only this module holds (island-safety-net: an unforgeable mark; app code cannot make an error one of these).
const OURS = new WeakSet();
// An SDK can catch the exception and reject a promise before it crosses the effect wrapper.
// Record the owner here. At rejection time, another provider may already have run.
let onGap;
export function observeDomGaps(fn) { onGap = fn; }
/** An error of next-native's DOM layer (a member native client components lack), marked as a DOM gap. */
export function domGap(message, Type = ReferenceError) {
  const error = new Type(message);
  OURS.add(error);
  onGap?.(error);
  return error;
}
/** Whether next-native's DOM layer made `error` (domGap): the safety net's first signal (safety-net.js). */
export const isOurs = (error) => !!error && typeof error === "object" && OURS.has(error);
// 2. the engine's own ReferenceError for a browser global the islands' global object does not have (release: no
// `document`). Its message is the engine's fixed format with the name (JavaScriptCore "Can't find variable: X",
// Hermes "Property 'X' doesn't exist"); the name counts only when it is a browser global this runtime lacks.
const ENGINE_MISSING = /^(?:Can't find variable: ([\w$]+)|Property '([\w$]+)' doesn't exist)$/;
const BROWSER_GLOBALS = new Set(["document", "ResizeObserver", "IntersectionObserver", "MutationObserver", "getComputedStyle",
  "Node", "Element", "Text", "Range", "Selection", "getSelection", "DocumentFragment", "ShadowRoot", "CSSStyleSheet", "DOMParser",
  "elementFromPoint", "matchMedia", "CanvasRenderingContext2D", "OffscreenCanvas", "Image"]);
const browserGlobal = (name) => BROWSER_GLOBALS.has(name) || /^(?:HTML|SVG)\w*Element$/.test(name);

/** Whether an island's error is one of native's DOM gaps (by its source; see above). */
export function isDomGap(error) {
  if (!error || typeof error !== "object") return false;
  if (isOurs(error)) return true;
  if (!(error instanceof ReferenceError)) return false;
  const m = ENGINE_MISSING.exec(String(error.message));
  const name = m && (m[1] || m[2]);
  return !!name && browserGlobal(name) && !(name in globalThis);
}

/** A message for an island's error when it is a DOM gap, else null. */
export function domErrorMessage(island, error) {
  if (!isDomGap(error)) return null;
  const message = String(error.message);
  return "next-native: client component " + island + " needs a DOM (" + message.replace(/^next-native: /, "").split(". ")[0] + "). " + DOM_FIXES;
}
