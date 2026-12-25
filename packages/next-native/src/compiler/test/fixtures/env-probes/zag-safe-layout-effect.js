// @zag-js/react / @ark-ui/react use-layout-effect.mjs: typeof globalThis.document
// expect-includes: true ? useLayoutEffect :
import { useEffect, useLayoutEffect } from "react";
var useSafeLayoutEffect = typeof globalThis.document !== "undefined" ? useLayoutEffect : useEffect;
export { useSafeLayoutEffect };
