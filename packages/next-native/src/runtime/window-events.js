// Window events across a page's JS contexts (SPEC §12): the native islands runtime and each web island's page are one
// window on the web. An Event or CustomEvent the app dispatches on `window` in one of them (a cookie banner's
// `cookie-consent-update`) is dispatched again on `window` in the others, a task later, in the order sent; its `detail`
// crosses as JSON. Not crossing: events the runtime or the browser fire themselves (trusted ones, or of a type a browser
// fires on a window: resize, popstate…), other event classes (StorageEvent, KeyboardEvent…), and an event that came
// from another context (no echo). Shared by web/window.js (native) and webview/window-events.js (the island page).
const BROWSER_TYPES = new Set(("load DOMContentLoaded pageshow pagehide beforeunload unload resize scroll scrollend popstate hashchange "
  + "online offline focus blur visibilitychange message messageerror storage error unhandledrejection rejectionhandled "
  + "languagechange orientationchange beforeprint afterprint").split(" ")); // (motion events: trusted when the runtime
// fires them; naming them here would keep motion.js in every release build: compiler/web-apis.ts scans text)
const arrived = new WeakSet(); // events dispatched here from another context

/** The message for an event dispatched on window (JSON text), or null when it stays in this context. */
export function outgoing(e, Event, CustomEvent, warn) {
  const proto = e && Object.getPrototypeOf(e);
  const custom = proto === CustomEvent.prototype;
  if (!(custom || proto === Event.prototype) || e.isTrusted || arrived.has(e) || BROWSER_TYPES.has(e.type)) return null;
  try {
    return JSON.stringify({ type: e.type, bubbles: e.bubbles, cancelable: e.cancelable, ...(custom && { custom, detail: e.detail }) });
  } catch (error) {
    warn?.(`next-native: the "${e.type}" event stays in this context: its detail cannot cross as JSON (${error})`);
    return null;
  }
}

/** The event a message from another context stands for, marked so it does not go back. */
export function incoming(m, Event, CustomEvent) {
  const init = { bubbles: m.bubbles, cancelable: m.cancelable };
  const e = m.custom ? new CustomEvent(m.type, { ...init, detail: m.detail }) : new Event(m.type, init);
  arrived.add(e);
  return e;
}
