// next/offline in the islands bundle: `useOffline()` follows the device's connectivity (navigator.onLine and the
// online / offline events, from the native path monitor) when next.config sets `experimental.useOffline`, as Next's
// hook follows its offline state; without the flag it is false, as Next's. Next's provider is mounted by its app router,
// which islands do not have: Next's own hook was false for good (next-docs-feature-audit). Next also turns offline when a
// navigation's request fails and retries it once online; natively a failed navigation shows the shell's "Tap to retry".
import { useSyncExternalStore } from "react";

const enabled = !!process.env.__NEXT_USE_OFFLINE;
const g = globalThis;
function subscribe(onChange) {
  void g.navigator?.onLine; // starts the native observer (web/navigator.js)
  g.addEventListener?.("online", onChange);
  g.addEventListener?.("offline", onChange);
  return () => { g.removeEventListener?.("online", onChange); g.removeEventListener?.("offline", onChange); };
}
const offline = () => g.navigator?.onLine === false;
const never = () => () => {};
const no = () => false;

export function useOffline() { return useSyncExternalStore(enabled ? subscribe : never, enabled ? offline : no, no); }
export function OfflineProvider({ children }) { return children; }
export function dispatchOfflineChange() {}
