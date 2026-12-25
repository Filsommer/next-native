// `next-view-transitions` (shuding's) in the islands bundle: on the web <ViewTransitions> wraps the root layout and runs
// navigations inside `document.startViewTransition` (Chrome's root cross-fade); its Link and useTransitionRouter
// navigate as next/link and Next's router do. Natively the provider renders its children and navigations are Next's
// own (the native screen transitions; React <ViewTransition> is the native view-transition path), so the layout is no
// longer one whole-page web island (form-builder:).
import { createElement, Fragment, useMemo } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";

export function ViewTransitions({ children }) {
  return createElement(Fragment, null, children);
}

export function Link(props) {
  return createElement(NextLink, props);
}

export function useTransitionRouter() {
  const router = useRouter();
  return useMemo(() => {
    const go = (method) => (href, { onTransitionReady, ...options } = {}) => {
      router[method](href, options);
      onTransitionReady?.();
    };
    return { ...router, push: go("push"), replace: go("replace") };
  }, [router]);
}
