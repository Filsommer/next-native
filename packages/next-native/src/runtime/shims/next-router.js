// `next/router` (the Pages Router) in the islands bundle. App Router apps reach it through libraries (@sentry/nextjs
// instruments both routers); Next's own module reads `document` when it loads. As in an App Router page, the router is
// not mounted: `useRouter()` throws Next's error, the singleton's events never fire, and its methods do nothing.
const events = { on() {}, off() {}, emit() {} };
const noop = () => {};
const singleton = { events, ready: noop, push: () => Promise.resolve(false), replace: () => Promise.resolve(false), reload: noop, back: noop, forward: noop, prefetch: () => Promise.resolve(), beforePopState: noop };

export default singleton;
export const Router = singleton;
export function useRouter() {
  throw new Error("NextRouter was not mounted. https://nextjs.org/docs/messages/next-router-not-mounted");
}
export function withRouter(Component) {
  return Component;
}
export function createRouter() {
  return singleton;
}
export function makePublicRouterInstance(router) {
  return router;
}
