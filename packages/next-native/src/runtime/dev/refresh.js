// React Fast Refresh in dev islands bundles (only the dev engine's entry imports this, right after the prelude, so
// the DevTools hook exists before islands.js injects the reconciler into it). The compiler gives every app module
// `$RefreshReg$`/`$RefreshSig$` (compiler/islands-dev.ts); dev/hot.js uses `__nnRefresh` to decide which modules
// accept their own updates and to re-render.
import { watchEmptyCommits } from "./empty-commits.js";
import RefreshRuntime from "react-refresh/runtime";

RefreshRuntime.injectIntoGlobalHook(globalThis);

// Dev toolbox. A successful return means a real call into the client runtime completed.
globalThis.__nnDevPing = () => true;

// React records an error boundary that failed (to remount it at the next refresh) only once a refresh handler is set,
// and react-refresh sets it at its first refresh with updates: a render error before the session's first Fast Refresh
// left its island empty after the fixing save (Chrome's next dev renders it again).
// One update of a placeholder family as the reconciler injects sets the handler (no root is mounted yet: nothing renders).
const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
globalThis.__nnHostCommit = watchEmptyCommits(hook, message => console.warn(message));
const inject = hook.inject;
hook.inject = function () {
  const id = inject.apply(this, arguments);
  for (const type of [() => null, () => null]) RefreshRuntime.register(type, "next-native %prime%");
  RefreshRuntime.performReactRefresh();
  return id;
};

// Export values, or null if reading one throws (a module whose body failed leaves bindings uninitialized).
function exportValues(exports) {
  try {
    return exports && typeof exports === "object" ? Object.keys(exports).filter((k) => k !== "__esModule").map((k) => [k, exports[k]]) : [];
  } catch {
    return null;
  }
}

// A short stable id per component family, for comparing a module's exports before and after an update.
const familyIds = new WeakMap();
let nextFamily = 1;
function familyId(type) {
  const family = RefreshRuntime.getFamilyByType(type);
  if (!family) return "?";
  if (!familyIds.has(family)) familyIds.set(family, nextFamily++);
  return familyIds.get(family);
}

globalThis.__nnRefresh = {
  register: RefreshRuntime.register,
  sig: RefreshRuntime.createSignatureFunctionForTransform,

  /**
   * React's refresh boundary: a module whose exports are all components re-renders in place. Returns what an
   * update must keep for that to stay valid (export names and component families), or null when it is no boundary.
   */
  boundary(id, exports) {
    const values = exportValues(exports);
    if (!values || values.length === 0 || !values.every(([, v]) => RefreshRuntime.isLikelyComponentType(v))) return null;
    // also covers components the transform cannot see (memo(), forwardRef(), HOC results)
    for (const [k, v] of values) RefreshRuntime.register(v, id + " %exports% " + k);
    return values.map(([k, v]) => k + ":" + familyId(v)).join(",");
  },

  /** Re-renders the updated components; returns the number of remounted component families (hook changes). */
  perform() {
    const update = RefreshRuntime.performReactRefresh();
    return update ? update.staleFamilies.size : 0;
  },
};
