// `nextjs-toploader` in the islands bundle: on the web <NextTopLoader /> injects nprogress' stylesheet and shows a thin
// bar while a navigation loads (nothing on a settled screen). Natively a navigation shows the native screen's own
// progress, so it renders nothing and useTopLoader's actions do nothing: no web island for a bar that is not drawn.
// `nextjs-toploader/app` (dist/app.js, the same shim) exports useRouter: Next's App Router whose push / replace start the
// bar first on the web; natively that is Next's router itself.
const self = () => actions;
const actions = { start: self, done: self, remove() {}, setProgress: self, inc: self, trickle: self, isStarted: () => false, isRendered: () => false, getPositioningCSS: () => "translate3d" };

export default function NextTopLoader() {
  return null;
}
export const useTopLoader = () => actions;
export { useRouter } from "next/navigation";
