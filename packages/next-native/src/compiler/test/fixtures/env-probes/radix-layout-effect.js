// @radix-ui/react-use-layout-effect, @sentry/react, HeroUI: the bare global-object probe
// expect-includes: true ? React.useLayoutEffect :
import * as React from "react";
var useLayoutEffect2 = globalThis?.document ? React.useLayoutEffect : () => {};
export { useLayoutEffect2 as useLayoutEffect };
