// DOMException, Event, CustomEvent, EventTarget, AbortController/AbortSignal (DOM Standard), without a DOM: targets
// have no parents, so dispatch is target-phase only. Listener lists live in a WeakMap, so the global object (window)
// can be a target without inheriting from EventTarget.

import { current, registered, run as runInScope } from "../effect-scope.js";

const CODES = {
  IndexSizeError: 1, HierarchyRequestError: 3, WrongDocumentError: 4, InvalidCharacterError: 5, NoModificationAllowedError: 7,
  NotFoundError: 8, NotSupportedError: 9, InvalidStateError: 11, SyntaxError: 12, InvalidModificationError: 13, NamespaceError: 14,
  InvalidAccessError: 15, TypeMismatchError: 17, SecurityError: 18, NetworkError: 19, AbortError: 20, URLMismatchError: 21,
  QuotaExceededError: 22, TimeoutError: 23, InvalidNodeTypeError: 24, DataCloneError: 25,
};

export class DOMException extends Error {
  constructor(message = "", name = "Error") {
    super(message);
    Object.defineProperty(this, "name", { value: String(name), writable: true, configurable: true });
  }
  get code() { return CODES[this.name] || 0; }
  get [Symbol.toStringTag]() { return "DOMException"; }
}

export class Event {
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Event: 1 argument required");
    this.type = String(type);
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.composed = !!init.composed;
    this.isTrusted = false;
    this.timeStamp = performance.now();
    this.target = this.currentTarget = null;
    this.eventPhase = 0;
    this.defaultPrevented = false;
    this._stop = 0; // 1 stopPropagation, 2 stopImmediatePropagation
    this._passive = false;
  }
  get srcElement() { return this.target; }
  get cancelBubble() { return this._stop > 0; }
  set cancelBubble(v) { if (v) this._stop ||= 1; }
  get returnValue() { return !this.defaultPrevented; }
  set returnValue(v) { if (!v) this.preventDefault(); }
  preventDefault() { if (this.cancelable && !this._passive) this.defaultPrevented = true; }
  stopPropagation() { this._stop ||= 1; }
  stopImmediatePropagation() { this._stop = 2; }
  composedPath() { return this.eventPhase === 0 ? [] : this._path || (this.currentTarget ? [this.currentTarget] : []); }
  get [Symbol.toStringTag]() { return "Event"; }
}
Object.assign(Event, { NONE: 0, CAPTURING_PHASE: 1, AT_TARGET: 2, BUBBLING_PHASE: 3 });

export class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
  get [Symbol.toStringTag]() { return "CustomEvent"; }
}

// Keep the original callback as the key for duplicate checks, removal, once and signal abort.
const listeners = new WeakMap(); // target -> Map<type, record[]>
// dev: a target's listener count, by type (leaks.test.ts: an AbortSignal's "abort" listeners)
if (process.env.NODE_ENV !== "production") (globalThis.__nnSizes ||= {}).listenersOf = (t, type) => listeners.get(t)?.get(type)?.length ?? 0;
const listenHooks = new WeakMap(); // target -> (type) => void, called on every addEventListener
const unlistenHooks = new WeakMap(); // target -> (type) => void, called after a listener was removed
const g = globalThis;

/** Lets a target start its event source lazily (the global object's native observers). */
export function onListen(target, hook) { listenHooks.set(target, hook); }
/** …and stop it once nobody listens (removeEventListener, a once listener's event, an aborted signal). */
export function onUnlisten(target, hook) { unlistenHooks.set(target, hook); }

function flags(options) {
  return typeof options === "object" && options !== null
    ? { capture: !!options.capture, once: !!options.once, passive: !!options.passive, signal: options.signal }
    : { capture: !!options, once: false, passive: false, signal: undefined };
}

export class EventTarget {
  addEventListener(type, callback, options) {
    if (callback == null) return;
    const target = this ?? g;
    const { capture, once, signal } = flags(options);
    let { passive } = flags(options);
    // Chrome's intervention: touchstart / touchmove listeners of the window, the document and <html> (each its own list) are
    // passive unless `passive: false` is asked for (wad-touch-events-native)
    if ((target === g || target.nodeType === 9 || target.$nnLite === "html") && (type === "touchstart" || type === "touchmove") && !(typeof options === "object" && options !== null && options.passive !== undefined)) passive = true;
    if (signal && signal.aborted) return;
    let byType = listeners.get(target);
    if (!byType) listeners.set(target, (byType = new Map()));
    type = String(type);
    const list = byType.get(type) || [];
    if (list.some((l) => l.callback === callback && l.capture === capture)) return;
    const record = { callback, run: registered(callback), capture, once, passive, removed: false, signal };
    byType.set(type, [...list, record]);
    // (the signal lets go of it once it is removed, as Chrome's abort algorithm handle)
    if (signal) signal.addEventListener("abort", (record.abort = () => target.removeEventListener(type, callback, { capture })));
    listenHooks.get(target)?.(type);
  }

  removeEventListener(type, callback, options) {
    const target = this ?? g;
    const byType = listeners.get(target);
    const list = byType && byType.get(String(type));
    if (!list) return;
    const capture = flags(options).capture;
    const i = list.findIndex((l) => l.callback === callback && l.capture === capture);
    if (i < 0) return;
    list[i].removed = true;
    if (list[i].signal) list[i].signal.removeEventListener("abort", list[i].abort);
    byType.set(String(type), list.filter((_, j) => j !== i));
    unlistenHooks.get(target)?.(String(type));
  }

  dispatchEvent(event) {
    if (!(event instanceof Event)) throw new TypeError("dispatchEvent: argument is not an Event");
    if (event.eventPhase !== 0) throw new DOMException("The event is already being dispatched.", "InvalidStateError");
    const target = this ?? g;
    event.target = event.currentTarget = target;
    event.eventPhase = 2;
    const list = listeners.get(target)?.get(event.type) || [];
    for (const l of list) {
      if (l.removed) continue;
      if (l.once) target.removeEventListener(event.type, l.callback, { capture: l.capture });
      event._passive = l.passive;
      invoke(l.run, target, event);
      event._passive = false;
      if (event._stop === 2) break;
    }
    const handler = event._stop === 2 || handlerSlots.get(target)?.has(event.type) ? null : target["on" + event.type];
    if (typeof handler === "function") invoke(handler, target, event);
    event.currentTarget = null;
    event.eventPhase = 0;
    return !event.defaultPrevented;
  }

  get [Symbol.toStringTag]() { return "EventTarget"; }
}

/** A native event that bubbles out of an island to the document and window (dom-element.js): `target`'s listeners of
 *  its type (the window's, or the document's own list of native UI events: web/document.js) for `phase` (1 capture,
 *  3 bubbling), the event's target kept. Returns whether one ran. */
export function invokeWindowListeners(event, phase, target = g) {
  const list = listeners.get(target)?.get(event.type);
  if (!list || !list.length) return false;
  let ran = false;
  event.currentTarget = target;
  event.eventPhase = phase;
  for (const l of list) {
    if (l.removed || l.capture !== (phase === 1)) continue;
    if (l.once) target.removeEventListener(event.type, l.callback, { capture: l.capture });
    event._passive = l.passive;
    ran = true;
    invoke(l.run, target, event);
    event._passive = false;
    if (event._stop === 2) break;
  }
  event.currentTarget = null;
  event.eventPhase = 0;
  return ran;
}

function deliver(callback, target, event) {
  if (typeof callback === "function") Reflect.apply(callback, target, [event]);
  else {
    const handle = callback.handleEvent;
    if (typeof handle !== "function") throw new TypeError("The listener's handleEvent is not callable.");
    Reflect.apply(handle, callback, [event]);
  }
}

/** Calls a listener; true when it threw (reported, as browsers do). */
function invoke(callback, target, event) {
  try {
    // A provider can synchronously dispatch to a pre-existing, unrelated listener.
    if (current) runInScope(null, deliver, undefined, [callback, target, event]);
    else deliver(callback, target, event);
    return false;
  } catch (e) {
    g.reportError(e);
    return true;
  }
}

/**
 * Dispatches through a parent chain as the DOM does in a tree (IndexedDB: request → transaction → database): capture
 * listeners from the outermost parent in, the target's own listeners, then (if the event bubbles) the parents'
 * bubbling listeners. Returns true when a listener threw ("legacy output did listeners throw").
 */
export function dispatchPath(target, event, parents) {
  event.target = target;
  let threw = false;
  const run = (t, phase) => {
    event.currentTarget = t;
    event.eventPhase = phase;
    const list = listeners.get(t)?.get(event.type) || [];
    for (const l of list) {
      if (l.removed || (phase === 1 && !l.capture) || (phase === 3 && l.capture)) continue;
      if (l.once) t.removeEventListener(event.type, l.callback, { capture: l.capture });
      event._passive = l.passive;
      threw = invoke(l.run, t, event) || threw;
      event._passive = false;
      if (event._stop === 2) return;
    }
  };
  const path = (event._path = [target, ...parents]);
  for (let i = path.length - 1; i > 0 && !event._stop; i--) run(path[i], 1);
  if (!event._stop) run(target, 2);
  if (event.bubbles) for (let i = 1; i < path.length && !event._stop; i++) run(path[i], 3);
  event.currentTarget = null;
  event.eventPhase = 0;
  return threw;
}

// Event handler attributes as HTML defines them (`img.onload = f`): a listener added when first set, so it runs in its
// place among the addEventListener ones (the global object's plain `on<type>` properties run after them instead)
const handlerSlots = new WeakMap(); // target -> Map<type, {fn}>
export function defineEventHandlers(proto, types) {
  for (const type of types) {
    Object.defineProperty(proto, "on" + type, {
      configurable: true,
      enumerable: true,
      get() { return handlerSlots.get(this)?.get(type)?.fn ?? null; },
      set(fn) {
        let slots = handlerSlots.get(this);
        if (!slots) handlerSlots.set(this, (slots = new Map()));
        let slot = slots.get(type);
        if (!slot) {
          slots.set(type, (slot = { fn: null }));
          this.addEventListener(type, (e) => { if (typeof slot.fn === "function") slot.fn.call(this, e); });
        }
        slot.fn = typeof fn === "function" ? fn : null;
      },
    });
  }
}

/** `target.on<type>` is run by a listener of the target's own (window.onerror's five arguments: web/window.js), not by
 *  dispatchEvent's generic call. */
export function claimHandler(target, type) {
  let slots = handlerSlots.get(target);
  if (!slots) handlerSlots.set(target, (slots = new Map()));
  slots.set(type, { fn: null });
}

/** Has `target` listeners (or an `on<type>` handler) for `type`? */
export function hasListeners(target, type) {
  return (listeners.get(target)?.get(type)?.length ?? 0) > 0 || typeof target["on" + type] === "function";
}
/** Whether `target` has a touchmove listener that can cancel the event (not passive): a scroll then waits for it. */
export function hasActiveTouchMove(target) {
  return (listeners.get(target)?.get("touchmove") || []).some((l) => !l.removed && !l.passive);
}

const INTERNAL = Symbol("internal");

export class AbortSignal extends EventTarget {
  constructor(token) {
    super();
    if (token !== INTERNAL) throw new TypeError("Illegal constructor");
    this.aborted = false;
    this.reason = undefined;
    this.onabort = null;
  }
  throwIfAborted() { if (this.aborted) throw this.reason; }

  static abort(reason) {
    const s = new AbortSignal(INTERNAL);
    signalAbort(s, reason);
    return s;
  }
  static timeout(ms) {
    const s = new AbortSignal(INTERNAL);
    setTimeout(() => signalAbort(s, new DOMException("The operation timed out.", "TimeoutError")), ms);
    return s;
  }
  static any(signals) {
    const s = new AbortSignal(INTERNAL);
    const list = [...signals];
    const done = list.find((x) => x.aborted);
    if (done) signalAbort(s, done.reason);
    else for (const x of list) x.addEventListener("abort", () => signalAbort(s, x.reason), { once: true });
    return s;
  }
  get [Symbol.toStringTag]() { return "AbortSignal"; }
}

function signalAbort(signal, reason) {
  if (signal.aborted) return;
  signal.aborted = true;
  signal.reason = reason === undefined ? new DOMException("signal is aborted without reason", "AbortError") : reason;
  const event = new Event("abort");
  event.isTrusted = true;
  signal.dispatchEvent(event);
}

export class AbortController {
  constructor() { this.signal = new AbortSignal(INTERNAL); }
  abort(reason) { signalAbort(this.signal, reason); }
  get [Symbol.toStringTag]() { return "AbortController"; }
}

/** A trusted event (fired by the platform) with extra fields, e.g. `{persisted}` or `{state}`. */
export function platformEvent(type, fields, Ctor = Event) {
  const e = new Ctor(type);
  e.isTrusted = true;
  return fields ? Object.assign(e, fields) : e;
}

// ---- The DOM's other event interfaces
// The DOM's event interfaces beyond Event / CustomEvent (UI Events, Pointer Events, Input Events, HTML's ErrorEvent,
// PromiseRejectionEvent, StorageEvent, PageTransitionEvent, SubmitEvent, ToggleEvent, CSS animation / transition
// events, the Clipboard API's and HTML drag and drop's) over events.js' Event, with Chrome 157's defaults: libraries
// construct them (`new StorageEvent("local-storage", …)` in usehooks-ts' useLocalStorage, `new KeyboardEvent("keydown")`)
// and test events with instanceof (`nativeEvent instanceof MouseEvent`: @mantine/hooks' useLongPress). dom-element.js
// builds native events as these (a tap's click is a PointerEvent, as in Chrome; a finger's touch events TouchEvents with
// their Touch / TouchList, as Chrome on Android: wad-touch-events-native).
// (in this module, not one of their own: dom-element.js builds native events with them, so they evaluate at launch;
// a module of their own was a startup chunk of its own:)

const MODIFIERS = { Alt: "altKey", Control: "ctrlKey", Meta: "metaKey", Shift: "shiftKey" };
function getModifierState(key) { return !!this[MODIFIERS[key]]; }

/** An Event subclass named `name` whose `fields` take the init dictionary's value or their default. */
function define(name, Base, fields, methods, statics, after) {
  const C = { [name]: class extends Base {
    constructor(type, init) {
      if (arguments.length === 0) throw new TypeError(`Failed to construct '${name}': 1 argument required, but only 0 present.`);
      super(type, init ?? {});
      const o = init ?? {};
      for (const k in fields) this[k] = o[k] !== undefined ? o[k] : fields[k];
      if (after) after(this, o);
    }
  } }[name];
  Object.defineProperty(C.prototype, Symbol.toStringTag, { get: () => name, configurable: true });
  for (const k in methods) Object.defineProperty(C.prototype, k, { value: methods[k], writable: true, configurable: true });
  return Object.assign(C, statics);
}

const MODS = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
export const UIEvent = define("UIEvent", Event, { view: null, detail: 0, which: 0 });
// x / y, pageX / pageY and offsetX / offsetY follow clientX / clientY in a fresh event (Chrome: no target, page not scrolled)
export const MouseEvent = define("MouseEvent", UIEvent, { screenX: 0, screenY: 0, clientX: 0, clientY: 0, ...MODS, button: 0, buttons: 0,
  relatedTarget: null, movementX: 0, movementY: 0 }, { getModifierState }, null, (e) => {
  e.x = e.pageX = e.offsetX = e.clientX; e.y = e.pageY = e.offsetY = e.clientY;
});
export const PointerEvent = define("PointerEvent", MouseEvent, { pointerId: 0, width: 1, height: 1, pressure: 0, tangentialPressure: 0,
  tiltX: 0, tiltY: 0, twist: 0, altitudeAngle: Math.PI / 2, azimuthAngle: 0, pointerType: "", isPrimary: false, persistentDeviceId: 0 },
  { getCoalescedEvents() { return []; }, getPredictedEvents() { return []; } });
export const WheelEvent = define("WheelEvent", MouseEvent, { deltaX: 0, deltaY: 0, deltaZ: 0, deltaMode: 0 }, null,
  { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
export const DragEvent = define("DragEvent", MouseEvent, { dataTransfer: null });
export const FocusEvent = define("FocusEvent", UIEvent, { relatedTarget: null });
export const KeyboardEvent = define("KeyboardEvent", UIEvent, { key: "", code: "", location: 0, ...MODS, repeat: false, isComposing: false,
  charCode: 0, keyCode: 0 }, { getModifierState }, { DOM_KEY_LOCATION_STANDARD: 0, DOM_KEY_LOCATION_LEFT: 1, DOM_KEY_LOCATION_RIGHT: 2,
  DOM_KEY_LOCATION_NUMPAD: 3 });
export const InputEvent = define("InputEvent", UIEvent, { data: null, isComposing: false, inputType: "", dataTransfer: null },
  { getTargetRanges() { return []; } });
export const CompositionEvent = define("CompositionEvent", UIEvent, { data: "" });
export const ErrorEvent = define("ErrorEvent", Event, { message: "", filename: "", lineno: 0, colno: 0, error: undefined });
export const PromiseRejectionEvent = define("PromiseRejectionEvent", Event, { promise: undefined, reason: undefined });
export const StorageEvent = define("StorageEvent", Event, { key: null, oldValue: null, newValue: null, url: "", storageArea: null });
export const PageTransitionEvent = define("PageTransitionEvent", Event, { persisted: false });
export const SubmitEvent = define("SubmitEvent", Event, { submitter: null });
export const ToggleEvent = define("ToggleEvent", Event, { oldState: "", newState: "" });
export const AnimationEvent = define("AnimationEvent", Event, { animationName: "", elapsedTime: 0, pseudoElement: "" });
export const TransitionEvent = define("TransitionEvent", Event, { propertyName: "", elapsedTime: 0, pseudoElement: "" });
export const ClipboardEvent = define("ClipboardEvent", Event, { clipboardData: null });

// Touch Events (Chrome 157 on Android): Touch (its init dictionary's members, `identifier` and `target` required),
// TouchList (not constructible: indexed, `length`, `item()`), TouchEvent (a UIEvent, not a MouseEvent)
const TOUCH_FIELDS = { clientX: 0, clientY: 0, screenX: 0, screenY: 0, pageX: 0, pageY: 0, radiusX: 0, radiusY: 0, rotationAngle: 0,
  force: 0, altitudeAngle: Math.PI / 2, azimuthAngle: 0, touchType: "direct" };
export class Touch {
  constructor(init) {
    const missing = arguments.length === 0 ? "1 argument required, but only 0 present."
      : init?.identifier === undefined ? "required member identifier is undefined." : init.target === undefined ? "required member target is undefined." : "";
    if (missing) throw new TypeError(`Failed to construct 'Touch': ${missing}`);
    this.identifier = Number(init.identifier) | 0;
    this.target = init.target;
    for (const k in TOUCH_FIELDS) this[k] = init[k] !== undefined ? (k === "touchType" ? String(init[k]) : Number(init[k])) : TOUCH_FIELDS[k];
  }
  get [Symbol.toStringTag]() { return "Touch"; }
}
export class TouchList {
  constructor() { throw new TypeError("Illegal constructor"); }
  item(i) { return this[i >>> 0] ?? null; }
  get [Symbol.toStringTag]() { return "TouchList"; }
}
TouchList.prototype[Symbol.iterator] = Array.prototype[Symbol.iterator];
/** A TouchList of `touches` (an array, a TouchList or nothing). */
export function touchList(touches) {
  const list = Object.create(TouchList.prototype);
  const all = touches ? Array.from(touches) : [];
  all.forEach((t, i) => { list[i] = t; });
  return Object.defineProperty(list, "length", { value: all.length });
}
export const TouchEvent = define("TouchEvent", UIEvent, { ...MODS }, { getModifierState }, null, (e, o) => {
  for (const k of ["touches", "targetTouches", "changedTouches"]) e[k] = touchList(o[k]);
});

/** The interface Chrome 157 dispatches a native event of `type` as. */
export function eventClass(type) {
  if (type === "animationend") return AnimationEvent;
  if (type === "transitionend") return TransitionEvent;
  if (type.startsWith("pointer") || type === "click" || type === "auxclick" || type === "contextmenu" || type === "gotpointercapture"
    || type === "lostpointercapture") return PointerEvent;
  if (type.startsWith("mouse") || type === "dblclick") return MouseEvent;
  if (type.startsWith("touch")) return TouchEvent;
  if (type === "keydown" || type === "keyup" || type === "keypress") return KeyboardEvent;
  if (type === "focus" || type === "blur" || type === "focusin" || type === "focusout") return FocusEvent;
  if (type === "input" || type === "beforeinput") return InputEvent;
  if (type === "wheel") return WheelEvent;
  if (type === "toggle" || type === "beforetoggle") return ToggleEvent;
  if (type === "submit") return SubmitEvent;
  return Event;
}

/** The interfaces above by name (web/index.js installs them as globals). */
export const UI_EVENTS = { UIEvent, MouseEvent, PointerEvent, WheelEvent, DragEvent, FocusEvent, KeyboardEvent, InputEvent, CompositionEvent, ErrorEvent, PromiseRejectionEvent, StorageEvent, PageTransitionEvent, SubmitEvent, ToggleEvent, AnimationEvent, TransitionEvent, ClipboardEvent,
  TouchEvent, Touch, TouchList };
