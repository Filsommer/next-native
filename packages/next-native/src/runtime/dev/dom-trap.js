// Dev islands only: reading `document` throws an error that names the fixes, at the line that did it; the island's
// error boundary adds which island it was (islands.js). While the bundle evaluates, `document` reads as undefined as
// in release, so import-time feature checks (`window.document && …`) behave the same. `typeof document` is compiled to
// "undefined" in every islands bundle, so guarded code never reaches the getter.
import { DOM_FIXES, domGap } from "../dom-errors.js";

const g = globalThis;
let armed = false;

Object.defineProperty(g, "document", {
  configurable: true,
  get() {
    if (!armed) return undefined;
    throw domGap("next-native: `document` is not available in native client components. " + DOM_FIXES);
  },
});

/** Called by startRuntime once every module has evaluated. */
g.__nnArmDomTrap = () => { armed = true; };
