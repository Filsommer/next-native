// @dnd-kit/utilities: React's canUseDOM chain kept in a name that picks the effect
// expect-includes: true ? useLayoutEffect :
import { useEffect, useLayoutEffect } from "react";
const canUseDOM = typeof window !== 'undefined' && typeof window.document !== 'undefined' && typeof window.document.createElement !== 'undefined';
const useIsomorphicLayoutEffect = canUseDOM ? useLayoutEffect : useEffect;
export { canUseDOM, useIsomorphicLayoutEffect };
