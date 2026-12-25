// react-dom for islands: the hooks and helpers client components import from it (useFormStatus, flushSync…), plus the
// internals the Flight client reads (resource hints, which have nothing to preload natively). There is no DOM:
// createPortal renders into an element an island rendered, into one of the page's (document.getElementById: a
// layout's `<div id="modal-root" />`) or into document.body (the page's <body>), in place as on the web; any other
// container and requestFormReset are not available.
import { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as ReactInternals, createElement, useContext, useMemo, version } from "react";
import { runtime } from "../forms.js";
import { ActivityType, ParkedContext } from "../route.js";

const noop = () => {};
const unsupported = (name) => () => {
  throw new Error(`next-native: react-dom ${name}() is not available in native client components`);
};

export const __DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = {
  d: { f: () => runtime.reconciler && runtime.reconciler.flushSyncWork(), r: unsupported("requestFormReset"), D: noop, C: noop, L: noop, m: noop, X: noop, S: noop, M: noop },
  p: 0,
  findDOMNode: null,
};

// react-dom's version is React's (react-dom refuses a react of another version): the app's React, not a copy that goes stale
export { version };
export const useFormStatus = () => ReactInternals.H.useHostTransitionStatus();
export const useFormState = (action, initialState, permalink) => ReactInternals.H.useFormState(action, initialState, permalink);
export const flushSync = (fn) => (runtime.reconciler ? runtime.reconciler.flushSyncFromReconciler(fn) : fn && fn());
export const unstable_batchedUpdates = (fn, a) => fn(a);
// What an island portals out of its placeholder (into #modal-root) leaves with it: hidden while its page is parked for
// going back (a slot swap: Nextgram's second photo), as on the web where that page unmounts. Not what it portals into
// an element of a page frozen with it (islands.js frozenAt; recharts 3 draws every layer through portals into <g>s of
// its own svg): that goes with the page's views, seen as they leave (a back swipe, a push) or under a presented route.
// Decided when its page freezes: an element of a page that leaves later (a layout's) keeps it hidden.
const Parked = ({ target, children }) => {
  const parked = useContext(ParkedContext);
  const withPage = useMemo(() => parked && !!target.el && !!runtime.frozenAt && runtime.frozenAt(target.el), [parked, target]);
  return createElement(ActivityType, { mode: parked && !withPage ? "hidden" : "visible" }, children);
};
export const createPortal = (children, container, key) => {
  const target = runtime.host && runtime.host.portalContainer(container);
  if (!target) return unsupported("createPortal")();
  return runtime.reconciler.createPortal(createElement(Parked, { target }, children), target, null, key == null ? null : "" + key);
};
export const requestFormReset = unsupported("requestFormReset");
export const preconnect = noop;
export const prefetchDNS = noop;
export const preinit = noop;
export const preinitModule = noop;
export const preload = noop;
export const preloadModule = noop;

export default {
  __DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, version, useFormStatus, useFormState, flushSync, unstable_batchedUpdates,
  createPortal, requestFormReset, preconnect, prefetchDNS, preinit, preinitModule, preload, preloadModule,
};
