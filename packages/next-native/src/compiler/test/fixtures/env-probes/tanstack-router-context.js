// @tanstack/react-router 1.x dist/esm/routerContext.js: a window member the guarded code assigns itself is its own
// global, no missing browser API: Chrome's answer
// expect-held: false
import * as React from "react";
const routerContext = React.createContext(null);
export function getRouterContext() {
  if (typeof document === "undefined") {
    return routerContext;
  }
  if (window.__TSR_ROUTER_CONTEXT__) {
    return window.__TSR_ROUTER_CONTEXT__;
  }
  window.__TSR_ROUTER_CONTEXT__ = routerContext;
  return routerContext;
}
