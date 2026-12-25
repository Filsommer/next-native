// window.navigation: the Navigation API's `navigate` event for history traversals (
// design A of juno-gap-intercept-back), so a page with unsaved edits asks before back leaves it, with the web's code:
//   navigation.addEventListener("navigate", (e) => { if (dirty && e.navigationType === "traverse" && e.cancelable) e.preventDefault(); });
// Native ties each listener to the page on top when it is added and holds every traversal away from a page with one
// (the iOS back swipe, which then does not move, Android's Back, VoiceOver's escape, history.back() / go(),
// router.back() / forward()): it asks here first (__nnNavigate), as a task of its own, so a confirm() in the listener
// waits for the answer. `cancelable` follows Chrome: a script traversal always, a native back only after a user
// activation since the last cancelled traversal (native counts it: a tap on server-rendered content too); without one
// the page leaves and the listener sees `cancelable` false. Only traversals fire it (Chrome fires it for pushes too);
// no navigate() / entries() / intercept().
// Natives (__nnWeb): navigateListen(token, on): a listener added or removed; navigateDone(go): the held traversal goes
// on, or not (a cancelled one uses the activation up).
import { AbortController, DOMException, Event, EventTarget, defineEventHandlers } from "./events.js";
import { withBasePath } from "../route.js";

const g = globalThis;
const native = () => g.__nnWeb;
const listeners = []; // navigate listeners: { callback, capture, once, token }
let lastToken = 0;

export class NavigationDestination {
  constructor(url) { this.url = url; }
  get key() { return ""; }
  get id() { return ""; }
  get index() { return -1; }
  get sameDocument() { return false; }
  getState() { return undefined; }
  get [Symbol.toStringTag]() { return "NavigationDestination"; }
}

export class NavigateEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    Object.assign(this, { navigationType: init.navigationType ?? "push", destination: init.destination ?? null, canIntercept: false,
      userInitiated: !!init.userInitiated, hashChange: false, signal: init.signal ?? new AbortController().signal, formData: null,
      downloadRequest: null, info: init.info, hasUAVisualTransition: false, sourceElement: null });
  }
  intercept() { throw new DOMException("Failed to execute 'intercept' on 'NavigateEvent': A traversal of another document cannot be intercepted.", "SecurityError"); }
  get [Symbol.toStringTag]() { return "NavigateEvent"; }
}

export class Navigation extends EventTarget {
  get currentEntry() { return { url: g.location.href, key: "", id: "", index: -1, sameDocument: true, getState: () => undefined }; }
  get canGoBack() { return !!g.__nnCanGoBack?.(); } // (location.js's: an import would split it into a startup chunk)
  back() { g.history.back(); return settled(); }
  forward() { g.history.forward(); return settled(); }
  addEventListener(type, callback, options) {
    if (String(type) !== "navigate") return super.addEventListener(type, callback, options);
    const o = typeof options === "object" && options !== null ? options : { capture: !!options };
    if (callback == null || o.signal?.aborted || listeners.some((l) => l.callback === callback && l.capture === !!o.capture)) return;
    const l = { callback, capture: !!o.capture, once: !!o.once, token: ++lastToken };
    listeners.push(l);
    o.signal?.addEventListener("abort", () => this.removeEventListener(type, callback, o));
    native().navigateListen?.(l.token, true);
  }
  removeEventListener(type, callback, options) {
    if (String(type) !== "navigate") return super.removeEventListener(type, callback, options);
    const capture = typeof options === "object" && options !== null ? !!options.capture : !!options;
    const i = listeners.findIndex((l) => l.callback === callback && l.capture === capture);
    if (i < 0) return;
    native().navigateListen?.(listeners[i].token, false);
    listeners.splice(i, 1);
  }
  get [Symbol.toStringTag]() { return "Navigation"; }
}
defineEventHandlers(Navigation.prototype, ["navigate", "navigatesuccess", "navigateerror", "currententrychange"]);
// (back() / forward()'s promises: settled at once, whatever the listeners say)
const settled = () => { const p = Promise.resolve(navigation.currentEntry); return { committed: p, finished: p }; };

export const navigation = new Navigation();

/** Native: a traversal by `delta` away from the page whose listeners are `tokens` ("1,3"): the event to those, as a task.
 *  `cancelable`: native holds it for the answer (navigateDone); else it goes on whatever the listeners do. */
g.__nnNavigate = (tokens, delta, userInitiated, cancelable, url) => {
  const mine = new Set(String(tokens).split(",").map(Number));
  const e = new NavigateEvent("navigate", { navigationType: "traverse", cancelable: !!cancelable, userInitiated,
    destination: new NavigationDestination(url ? g.location.origin + withBasePath(url) : "") });
  e.isTrusted = true;
  e.target = e.currentTarget = navigation;
  e.eventPhase = 2;
  for (const l of listeners.slice()) {
    if (!mine.has(l.token) || !listeners.includes(l)) continue;
    if (l.once) navigation.removeEventListener("navigate", l.callback, { capture: l.capture });
    try { typeof l.callback === "function" ? l.callback.call(navigation, e) : l.callback.handleEvent(e); } catch (err) { g.reportError(err); }
    if (e._stop === 2) break;
  }
  e.currentTarget = null;
  e.eventPhase = 0;
  if (cancelable) native().navigateDone(!e.defaultPrevented);
  return !e.defaultPrevented;
};
