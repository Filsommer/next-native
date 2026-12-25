// react-stately 3.x dist/private/utils/useControlledState.mjs: an effect selector isoLayoutEffects' patterns do not take
// (`P || React >= 19 ? …`): the browser's effect, not listed as unjudged (dev's notice was a false alarm)
// expect-held: true
import * as $1CcWn$react from "react";
const $3e6197669829fe11$var$useEarlyEffect = typeof document !== 'undefined' || parseInt((0, $1CcWn$react).version, 10) >= 19 ? (0, $1CcWn$react)['useInsertionEffect'] ?? (0, $1CcWn$react).useLayoutEffect : ()=>{};
export function useEarly(f) { $3e6197669829fe11$var$useEarlyEffect(f); }
