// guarded code that uses only what islands have (the window's storage and timers, navigator.onLine, a new global):
// Chrome's answer
// expect-held: false,true
export function remember(key, value) {
  if (typeof document === "undefined") return;
  window.localStorage.setItem(key, JSON.stringify(value));
  window.__lastSaved = Date.now();
  requestAnimationFrame(() => console.log(navigator.onLine, new URL(location.href).pathname));
}
export const online = () => (typeof document !== "undefined" ? navigator.onLine && typeof window.Notification !== "undefined" : true);
