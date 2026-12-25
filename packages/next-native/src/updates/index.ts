// `@next-native/core/updates` (docs/guides/updates.md): how the app learns of, shows and applies a new version of itself.
//
//   import { useUpdates, useDeferUpdates } from "@next-native/core/updates";
//
//   const { state, apply } = useUpdates({ handle: ["ready"] });  // the app's own card instead of the built-in banner
//   if (state === "ready") return <Card onPress={apply}>A new version is ready</Card>;
//
//   useDeferUpdates(inCheckout);  // no banner, no automatic switch while true (a required update still blocks)
//
// On the web the browser runs the deployment it loaded, and Next makes a hard navigation on a mismatch by itself: the
// state is always 'none', apply() reloads the page and the rest does nothing. The islands bundle resolves this entry to
// index.native.ts.
import type { UpdateCase, Updates, UpdatesControls, UseUpdatesOptions } from './types';
export type { UpdateCase, UpdateState, Updates, UpdatesControls, UseUpdatesOptions } from './types';

const NONE: Updates = { state: 'none', reason: null, deployment: '', current: '', storeUrl: null };

/** The state now. */
export function getUpdates(): Updates {
  return NONE;
}

/** `listener` hears every change of the state; returns the unsubscribe. */
export function onUpdate(_listener: (u: Updates) => void): () => void {
  return () => {};
}

/** `ready` / `required`: switch to the newest deployment now; `store`: open the store page. The web: reloads. */
export function applyUpdate(): void {
  if (typeof location !== 'undefined') location.reload();
}

/** The app draws these cases itself until the returned function is called (`useUpdates({ handle })` in a component). */
export function handleUpdates(_cases: UpdateCase[]): () => void {
  return () => {};
}

/** No banner and no automatic switch until the returned function is called (a required update still blocks). */
export function deferUpdates(): () => void {
  return () => {};
}

export function useUpdates(_options?: UseUpdatesOptions): Updates & UpdatesControls {
  return { ...NONE, apply: applyUpdate };
}

/** While `active` (default true) and the component is mounted: no banner, no automatic switch (`deferUpdates`). */
export function useDeferUpdates(_active = true): void {}
