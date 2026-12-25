// next/error in the islands bundle: Next's `catchError(fallback)` boundary (client/components/catch-error.js) on the
// native router. Next's reads its app router context and pathname, which islands do not have: `retry()` only reset the
// boundary (no refresh of the server's data) and a navigation to another route kept the error shown
// (next-docs-feature-audit). The default export stays Next's error page component.
import { Component, createElement, startTransition } from "react";
import { nativeRouter, usePathname } from "./next-navigation.js";

export { default } from "next/dist/pages/_error.js";

// redirect(), notFound(), forbidden(), unauthorized() are handled by other boundaries, as Next's isNextRouterError
const routerError = (e) => !!e && /^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK)/.test(String(e.digest ?? e.message ?? ""));

class CatchError extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, previousPathname: props.pathname, retried: null };
    this.reset = () => this.setState({ error: null });
    // as Next's: the page re-renders from fresh server data in a transition, the boundary reset. Native's refresh
    // lands later than the reset: a Server Component's error in these children (islands.js SlotError) is thrown again
    // until it does, so the boundary also clears when the refreshed page's children come (`retried`: the ones it had)
    this.retry = () => startTransition(() => { nativeRouter.refresh(); this.setState({ error: null, retried: this.props.children }); });
  }
  static getDerivedStateFromError(thrownValue) {
    if (routerError(thrownValue)) throw thrownValue;
    return { error: { thrownValue } };
  }
  static getDerivedStateFromProps(props, state) {
    // a navigation to another route clears the error, as Next's
    if (props.pathname !== state.previousPathname && state.error) return { error: null, previousPathname: props.pathname, retried: null };
    if (state.retried && props.children !== state.retried) return { error: null, previousPathname: props.pathname, retried: null };
    return { error: state.error, previousPathname: props.pathname };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return createElement(this.props.fallback, { props: this.props.props, errorInfo: { error: this.state.error.thrownValue, reset: this.reset, retry: this.retry } });
  }
}

export function catchError(fallback) {
  const Fallback = ({ props, errorInfo }) => fallback(props, errorInfo);
  Fallback.displayName = fallback.name || "CatchErrorFallback";
  return ({ children, ...props }) => createElement(CatchError, { pathname: usePathname(), fallback: Fallback, props }, children);
}
