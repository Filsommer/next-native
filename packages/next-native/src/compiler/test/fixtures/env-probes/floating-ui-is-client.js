// @floating-ui/react-dom 2.1.9 dist/floating-ui.react-dom.mjs: a kept test whose only use isoLayoutEffects answers is no
// unjudged probe (dev's notice and check's finding were false alarms)
import { useLayoutEffect } from "react";
var isClient = typeof document !== 'undefined';
var noop = function noop() {};
var index = isClient ? useLayoutEffect : noop;
export { index as useIsoLayoutEffect };
// expect-includes: var index = true ? useLayoutEffect : noop;
