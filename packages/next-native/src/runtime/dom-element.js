// The DOM members of islands' host instances that libraries use on refs (corpus-islands-dom; forms.js has the form,
// geometry and selector ones): EventTarget (addEventListener/removeEventListener/dispatchEvent), classList, dataset,
// style (a CSSStyleDeclaration over the element's inline style), toggleAttribute, the node tree (childNodes, siblings,
// textContent, nodeType/nodeName), compareDocumentPosition, and document.createTreeWalker. Everything works on the
// elements an island rendered (its fibers), as forms.js's tree does: elements outside it are not reachable.
//
// Events. Native sends each event it bubbles once per element whose `$events` name it (`__nnDispatch(viewId,
// "onClick", payload)`, payload `$nnEvent`: one serial per native dispatch, `$nnTarget`: the element it happened on).
// A listener added from JS puts its React-style name into the element's `$events`, so native sends it there too. The
// first call of an event runs it on the island's whole element path in DOM order: React's capture handlers (React
// listens at its root), the DOM listeners' capture phase, the target, the bubble phase, then React's bubbling handlers;
// stopPropagation and preventDefault as on the web. Native's later calls for elements on that path do nothing; an
// element above the island's root (an island holding this one in its server children) gets its own path.
// Pointer events come from native touches (down, moves within the slop, up, cancel when the page scrolls), each followed
// by its touch event (touchstart, touchmove once past the slop, touchend, touchcancel), the mouse compatibility events
// and the click at a tap's end, as Chrome on Android reports a finger (wad-touch-events-native); a touch the page takes
// for a scroll gets pointercancel and then uncancelable touchmoves and its touchend at the lift (no touchcancel).
import { geometryChanged } from "./web/style-epoch.js";
import { attributeChanged, observing } from "./web/mutation-observer.js";
import { Event, eventClass, hasActiveTouchMove, hasListeners, invokeWindowListeners, Touch, touchList, UIEvent } from "./web/events.js";
import { pageScroll } from "./web/window.js";

const g = globalThis;
const HANDLED = 1, STOP_PROPAGATION = 2, DEFAULT_PREVENTED = 4;

// React-style name native sends -> the DOM event types it is (the last one is the one React's handler follows)
const NATIVE_TYPES = { onFocus: ["focus", "focusin"], onBlur: ["blur", "focusout"], onDoubleClick: ["dblclick"] };
const domTypes = (name) => NATIVE_TYPES[name] || [name.slice(2).toLowerCase()];
// DOM type -> the name native sends (focus/focusin both come from native's focus)
// <video>/<audio>'s events (ios DOM/NNMedia, android render/NNMedia) and <img>'s load / error (DOM/NNImageEvents): they
// do not bubble and cannot be cancelled
const MEDIA = { load: "onLoad", loadstart: "onLoadStart", durationchange: "onDurationChange", loadedmetadata: "onLoadedMetadata", loadeddata: "onLoadedData",
  canplay: "onCanPlay", canplaythrough: "onCanPlayThrough", play: "onPlay", playing: "onPlaying", pause: "onPause", timeupdate: "onTimeUpdate",
  seeking: "onSeeking", seeked: "onSeeked", ended: "onEnded", volumechange: "onVolumeChange", ratechange: "onRateChange", error: "onError",
  emptied: "onEmptied", nncuechange: "onNnCueChange", nnlottie: "onNnLottie" }; // nncuechange: a text track's active cues (forms.js
// textTracks); nnlottie: the native Lottie player's events, their `detail` from the payload (shims/lottie-player.js)
// a dialog's, popover's or details' events (DOM/NNTopLayer, NNDetails): they do not bubble; `beforetoggle` is cancelable
// when opening (its payload says), dialog `cancel` always (ToggleEvent's oldState / newState come in the payload)
const TOGGLE = { toggle: "onToggle", beforetoggle: "onBeforeToggle", close: "onClose", cancel: "onCancel" };
const CSS_END = { animationend: "onAnimationEnd", transitionend: "onTransitionEnd" };
const NATIVE_NAME = { ...CSS_END, focusin: "onFocus", focusout: "onBlur", dblclick: "onDoubleClick", ...MEDIA, ...TOGGLE };
// React listens to these on the element itself (non-delegated), from its commit: its handler runs before listeners
// added later (media events, a field's invalid: Chrome 157 + React 19, form-validity-focus)
const MEDIA_NAMES = new Set([...Object.values(MEDIA), "onInvalid"]);
const NATIVE = new Set(["click", "dblclick", "pointerdown", "pointerup", "pointermove", "pointercancel", "pointerover", "pointerout",
  "pointerenter", "pointerleave", "mousedown", "mouseup", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave",
  "touchstart", "touchmove", "touchend", "touchcancel", "keydown", "focus", "blur", "focusin", "focusout", "input", "change", "submit", "reset", "invalid", "scroll", "fullscreenchange", ...Object.keys(CSS_END), ...Object.keys(MEDIA), ...Object.keys(TOGGLE)]);
const nativeName = (type) => NATIVE_NAME[type] || "on" + (CAMEL[type] || (type === "gotpointercapture" ? "GotPointerCapture" : "LostPointerCapture"));
const CAMEL = Object.fromEntries([...NATIVE].map((t) => [t, t.replace(/^(pointer|mouse|key|focus|touch)(.)/, (_, a, b) => a[0].toUpperCase() + a.slice(1) + b.toUpperCase()).replace(/^[a-z]/, (c) => c.toUpperCase())]));
const TO_WINDOW = new Set(["fullscreenchange"]); // a non-bubbling native event (no serial) that reaches document / window listeners
// The native events whose document / window listeners native learns (`__nn.formOp("documentEvents")`, syncDocumentEvents):
// each of their dispatches gets the window's then the document's capture listeners before the first element of its path
// (React's capture handlers between them) and the document's then the window's bubbling listeners after React's bubbling
// handlers: when native's bubbling reached the document's root unstopped (native's last call, id 0: dispatchDocument),
// or when a React handler stopped it (React's root is the document: its other listeners still run, segment). The
// document keeps its own listener list of these types (web/document.js), the window's EventTarget is the global's.
export const DOC_TYPES = new Set(["click", "dblclick", "pointerdown", "pointerup", "pointermove", "pointercancel", "pointerover", "pointerout",
  "mousedown", "mouseup", "mousemove", "mouseover", "mouseout", "keydown", "focus", "blur", "focusin", "focusout", "input", "change",
  "submit", "reset", "cancel", "touchstart", "touchmove", "touchend", "touchcancel", ...Object.keys(CSS_END)]);
export const FULLSCREEN = "onFullscreenchange"; // native's name of it (NNIslands.dispatch: "on" + the type capitalized)
const NON_BUBBLING = new Set(["focus", "blur", "pointerenter", "pointerleave", "mouseenter", "mouseleave", "scroll", "invalid", ...Object.keys(MEDIA), ...Object.keys(TOGGLE)]);
// React dispatches these to each element they concern, not along a path (native sends them to each listening element)
const PER_ELEMENT = new Set(["onPointerEnter", "onPointerLeave", "onMouseEnter", "onMouseLeave", "onScroll"]);
// React's enter/leave handlers run from the over/out event at its root (before the DOM's enter/leave events), on every
// element of the path: enter outermost first, leave innermost first. A touch pointer starts and ends outside the page. Its compatibility
// mouse moves from the previous tap, so enter/leave skip ancestors shared with the related target.
const REACT_ENTER_LEAVE = { onPointerOver: "onPointerEnter", onPointerOut: "onPointerLeave", onMouseOver: "onMouseEnter", onMouseOut: "onMouseLeave" };
const ENTER_LEAVE_SOURCE = Object.fromEntries(Object.entries(REACT_ENTER_LEAVE).map(([k, v]) => [v, k]));
const NOT_CAPTURE = new Set(["onGotPointerCapture", "onLostPointerCapture"]); // event names that end in "Capture"
const CAPTURE_TYPES = new Set(["gotpointercapture", "lostpointercapture"]); // JS fires them (pointer capture, below)
const CAPTURE_NAMES = new Set(["onPointerDown", "onGotPointerCapture", "onLostPointerCapture"]);

/** The `$events` of an element: its React handlers' names (a capture handler's event too) and its DOM listeners'. */
/** Not an event: the marker of a touchmove listener that may cancel it, in `$events` and the document's events. */
const ACTIVE_MOVE = "onTouchMoveActive";
export function nativeEvents(handlers, inst, tag) {
  const out = handlers ? Object.keys(handlers) : [];
  // a video's fullscreenchange bubbles to the document (its listeners are the window's: web/document.js), so native
  // sends it to every video, listened to or not (segment runs the window's listeners after the island's path)
  if ((tag || (inst && inst.localName)) === "video" && !out.includes(FULLSCREEN)) out.push(FULLSCREEN);
  for (const k of out) if (k.endsWith("Capture") && !NOT_CAPTURE.has(k)) { const base = k.slice(0, -7); if (!out.includes(base)) out.push(base); }
  for (const k of out) { const over = ENTER_LEAVE_SOURCE[k]; if (over && !out.includes(over)) out.push(over); } // React's enter
  const listeners = inst && inst.dom && inst.dom.listeners;
  if (listeners) for (const [type, list] of listeners) if (list.length && (NATIVE.has(type) || CAPTURE_TYPES.has(type)) && !out.includes(nativeName(type))) out.push(nativeName(type));
  // a touchmove listener that may cancel it (an element's are not passive by default): native waits for the touch's
  // first touchmove before a pan begins (Chrome's slow path: a reorderable list's long-press drag keeps the page still)
  const tm = listeners && listeners.get("touchmove");
  if (tm && tm.some((l) => !l.removed && !l.passive) && !out.includes(ACTIVE_MOVE)) out.push(ACTIVE_MOVE);
  // a touch's capture state needs its start and end (pointer capture, below): a pointerdown listener or a capture
  // listener has native send them too
  if (out.some((k) => CAPTURE_NAMES.has(k))) for (const k of ["onPointerDown", "onPointerUp", "onPointerCancel"]) if (!out.includes(k)) out.push(k);
  return out;
}

/** Tells native which DOC_TYPES the window (= the document) has listeners for, as native's names: it calls JS for them
 *  at the end of an unstopped bubbling only then, so no event costs JS while none listens. On every add / remove of a
 *  window listener of one of those types (web/window.js), and of the document's or <html>'s (web/document.js). */
let docSent = "[]";
export function syncDocumentEvents(type) {
  if (!DOC_TYPES.has(type) || !g.__nn || !g.__nn.formOp) return;
  const names = [];
  const doc = g.__nnDocument;
  const on = (t) => hasListeners(g, t) || (!!doc && (hasListeners(doc, t) || hasListeners(doc.documentElement, t) || hasListeners(doc.body, t)));
  for (const t of DOC_TYPES) if (on(t) && !names.includes(nativeName(t))) names.push(nativeName(t));
  if (hasActiveTouchMove(g) || (doc && (hasActiveTouchMove(doc) || hasActiveTouchMove(doc.documentElement) || hasActiveTouchMove(doc.body)))) names.push(ACTIVE_MOVE); // `passive: false` (above)
  const json = JSON.stringify(names);
  if (json !== docSent) g.__nn.formOp("documentEvents", 0, (docSent = json));
}

// ---- EventTarget ---------------------------------------------------------------------------------------------------

const domState = (inst) => inst.dom || (inst.dom = { listeners: null, classList: null, dataset: null, style: null, jsStyle: null });
function flags(options) {
  return typeof options === "object" && options !== null
    ? { capture: !!options.capture, once: !!options.once, passive: !!options.passive, signal: options.signal }
    : { capture: !!options, once: false, passive: false, signal: undefined };
}
function addListener(inst, type, callback, options, sync) {
  if (callback == null) return;
  const { capture, once, passive, signal } = flags(options);
  if (signal && signal.aborted) return;
  const d = domState(inst);
  const map = d.listeners || (d.listeners = new Map());
  type = String(type);
  const list = map.get(type) || [];
  if (list.some((l) => l.callback === callback && l.capture === capture)) return;
  const record = { callback, capture, once, passive, removed: false, signal };
  map.set(type, [...list, record]);
  // (the signal lets go of it once it is removed or its element deleted, `dropSignals`: Chrome's abort algorithm handle)
  if (signal) signal.addEventListener("abort", (record.abort = () => removeListener(inst, type, callback, { capture })));
  // CSS clocks only need watching while something listens. Remember how to retire the
  // subscription even on automatic removal (once / AbortSignal).
  if (Object.hasOwn(CSS_END, type)) record.sync = sync;
  if (NATIVE.has(type)) sync(inst, nativeName(type));
  if (type === "touchmove" && !passive) sync(inst, ACTIVE_MOVE);
}
function removeListener(inst, type, callback, options) {
  const list = inst.dom && inst.dom.listeners && inst.dom.listeners.get(String(type));
  if (!list) return;
  const capture = flags(options).capture;
  const i = list.findIndex((l) => l.callback === callback && l.capture === capture);
  if (i < 0) return;
  list[i].removed = true;
  if (list[i].signal) list[i].signal.removeEventListener("abort", list[i].abort);
  inst.dom.listeners.set(String(type), list.filter((_, j) => j !== i));
  if (list.length === 1 && list[i].sync) list[i].sync(inst, nativeName(type), true);
}
/** React deleted `inst` (host-config.js detachDeletedInstance): the signals of its listeners let go of it. */
export function dropSignals(inst) {
  const map = inst.dom && inst.dom.listeners;
  if (map) for (const list of map.values()) for (const l of list) if (l.signal) l.signal.removeEventListener("abort", l.abort);
}
/** Runs `inst`'s listeners of `event.type` for the event's current phase (2: all, capture ones first). */
function invokeListeners(inst, event, phase) {
  const list = inst.dom && inst.dom.listeners && inst.dom.listeners.get(event.type);
  if (!list || !list.length) return false;
  event.currentTarget = inst;
  event.eventPhase = phase;
  let ran = false;
  const order = phase === 2 ? [true, false] : [phase === 1];
  for (const capture of order) {
    for (const l of list) {
      if (l.removed || l.capture !== capture) continue;
      if (l.once) removeListener(inst, event.type, l.callback, { capture });
      event._passive = l.passive;
      ran = true;
      try {
        if (typeof l.callback === "function") l.callback.call(inst, event);
        else if (l.callback && typeof l.callback.handleEvent === "function") l.callback.handleEvent(event);
      } catch (e) { g.reportError(e); }
      event._passive = false;
      if (event._stop === 2) return ran;
    }
  }
  return ran;
}
/** One DOM event along `path` (target first): capture, target, bubble. Returns whether a listener ran. */
function propagate(event, path, atTarget, beforeTarget) {
  let ran = false;
  const start = atTarget ? 1 : 0;
  for (let i = path.length - 1; i >= start && !event._stop; i--) ran = invokeListeners(path[i], event, 1) || ran;
  if (beforeTarget && !event._stop) ran = beforeTarget() || ran; // React's listener on the element (segment's reactFirst)
  if (atTarget && !event._stop) ran = invokeListeners(path[0], event, 2) || ran;
  if (event.bubbles) for (let i = start; i < path.length && !event._stop; i++) ran = invokeListeners(path[i], event, 3) || ran;
  event.currentTarget = null;
  event.eventPhase = 0;
  return ran;
}

/** `el.dispatchEvent(event)` from JS: the event along the island's element path (DOM listeners; React's handlers only
 *  see native events). */
function dispatchScripted(inst, event, tree) {
  if (!(event instanceof Event)) throw new TypeError("dispatchEvent: argument is not an Event");
  const path = [inst];
  for (let p = tree.hostParent(inst); p; p = tree.hostParent(p)) path.push(p);
  event.target = inst;
  event.composedPath = () => path.slice();
  propagate(event, path, true);
  return !event.defaultPrevented;
}

// ---- native events -------------------------------------------------------------------------------------------------

let current = null; // the native event being dispatched: {serial, name, done: Set<id>, stopped, prevented, events}
/** A native event dispatched from inside another one's handler (el.click(): forms.js): the outer event's state is back
 *  afterwards, so native's further calls of its bubbling find it done rather than run its path again. */
export function nestedDispatch(run) { const outer = current; try { return run(); } finally { current = outer; } }
/** HTML's user activation: when an activating input (a tap, click or key press) last reached JS (performance.now();
 *  DeviceMotionEvent.requestPermission, navigator.share need one in the last 5 s, web/motion.js, web/share.js).
 *  `scripted` > 0 while JS calls native (forms.js op): the events native sends then come from el.click(),
 *  form.requestSubmit(), el.blur(), not a finger, and activate nothing (Chrome: a click() from a timer cannot share). */
export const userActivation = { at: -Infinity, scripted: 0 };
// the tap / key events, and those native sends only for a tap or a key on an element listening to nothing else: the
// submit of a submit button or Enter, a checkbox's or picker's change, typing's input (a keydown in Chrome)
const ACTIVATING = new Set(["onClick", "onPointerUp", "onTouchEnd", "onKeyDown", "onMouseDown", "onPointerDown", "onSubmit", "onChange", "onInput"]);
export const activate = (name) => { if (ACTIVATING.has(name) && !userActivation.scripted) userActivation.at = g.performance.now(); };
/** The element focused last (document.activeElement): by focus() / blur() from JS and the focus events native sends
 *  (to elements with a focus listener on their path); null: <body>. */
export const focused = { el: null };

/** The DOM event (for one type) of a native event, with the payload's fields (pointer, mouse, key) as Chrome has them. */
// not cancelable (Chrome 157 + React 19.3.1, form-validity-focus): focus / blur / input / change and enter / leave
const NOT_CANCELABLE = new Set(["scroll", "pointerenter", "pointerleave", "mouseenter", "mouseleave", "focus", "focusin", "blur", "focusout",
  "input", "change", "fullscreenchange", "touchcancel", ...Object.keys(CSS_END)]);
// Native gives a file input's cancel a bubbling event serial. A dialog's cancel has none and can veto closing.
const bubblesType = (type, payload) => type === "cancel" ? payload.$nnEvent != null : !NON_BUBBLING.has(type);
function cancelableType(type, payload) {
  if (type === "cancel") return !bubblesType(type, payload);
  if (type in TOGGLE) return type === "beforetoggle" && !!payload.cancelable;
  // A scroll's touchmoves and touchend carry `cancelable: false`.
  return payload.cancelable !== false && !NOT_CANCELABLE.has(type) && !(type in MEDIA) && !CAPTURE_TYPES.has(type);
}
// the event path above an island's elements (Chrome's: <body>, <html>, the document, the window)
const documentPath = () => { const d = g.__nnDocument; return d ? [d.body, d.documentElement, d, g] : []; };
function domEvent(type, payload, target, path) {
  // as the interface Chrome dispatches it (a tap's click is a PointerEvent, a key a KeyboardEvent: web/events.js)
  const Ctor = eventClass(type);
  const e = new Ctor(type, { bubbles: bubblesType(type, payload), cancelable: cancelableType(type, payload), composed: !(type in TOGGLE) });
  if (type === "animationend" || type === "transitionend") {
    const key = type === "animationend" ? "animationName" : "propertyName";
    Object.assign(e, { [key]: payload[key], elapsedTime: payload.elapsedTime, pseudoElement: payload.pseudoElement });
  }
  if (e instanceof UIEvent) e.view = g;
  if (payload.oldState) Object.assign(e, { oldState: payload.oldState, newState: payload.newState }); // ToggleEvent
  if (payload.detail !== undefined) e.detail = payload.detail; // (nnlottie)
  e.isTrusted = true;
  e.target = target;
  e.composedPath = () => [...path, ...documentPath()];
  const pointer = type.startsWith("pointer") || CAPTURE_TYPES.has(type);
  if (pointer || type.startsWith("mouse") || type === "click" || type === "dblclick") {
    const x = payload.clientX ?? payload.x ?? 0, y = payload.clientY ?? payload.y ?? 0;
    const down = type === "pointerdown" || type === "mousedown" || (type === "pointermove" && payload.buttons !== 0);
    // pageX/pageY: the page's scroll offset (web/window.js) read only when asked
    Object.defineProperties(e, { pageX: { get: () => x + (g.scrollX || 0), configurable: true }, pageY: { get: () => y + (g.scrollY || 0), configurable: true } });
    Object.assign(e, { clientX: x, clientY: y, screenX: x, screenY: y,
      x, y, offsetX: 0, offsetY: 0, movementX: 0, movementY: 0, button: type.endsWith("move") || type.endsWith("over") || type.endsWith("out")
        || type.endsWith("enter") || type.endsWith("leave") ? -1 + (pointer ? 0 : 1) : 0, buttons: down ? 1 : 0,
      altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, relatedTarget: payload.relatedTarget ?? null, detail: type === "click" ? 1 : 0, view: g,
      getModifierState: () => false });
    if (pointer) Object.assign(e, { pointerId: 1, pointerType: payload.pointerType || "touch", isPrimary: true, width: 1, height: 1, pressure: down ? 0.5 : 0, tiltX: 0, tiltY: 0, twist: 0 });
  } else if (type.startsWith("touch")) {
    // one finger (native tracks one touch), identifier 0 as Chrome's first; its target is where it began (native sends
    // the touch's events there); touchend / touchcancel: no touches left, the lifted one changed
    const x = payload.clientX ?? payload.x ?? 0, y = payload.clientY ?? payload.y ?? 0;
    const page = pageScroll(); // Both coordinates belong to the same instant, even while the page is moving.
    const touch = new Touch({ identifier: 0, target, clientX: x, clientY: y, screenX: x, screenY: y, pageX: x + (page.x || 0), pageY: y + (page.y || 0) });
    const down = type === "touchstart" || type === "touchmove" ? [touch] : [];
    Object.assign(e, { touches: touchList(down), targetTouches: touchList(down), changedTouches: touchList([touch]) });
  } else if (type === "keydown" || type === "keyup") {
    Object.assign(e, { key: payload.key, code: payload.code || "", repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, getModifierState: () => false });
  } else if (type === "focus" || type === "blur" || type === "focusin" || type === "focusout") {
    e.relatedTarget = null;
  } else if (type === "submit") {
    e.submitter = payload.$submitter || null; // SubmitEvent's (islands.js __nnDispatch resolves native's id)
  }
  return e;
}

// ---- pointer capture (Pointer Events §10) ---------------------------------------------------------------------------
// One pointer (id 1, as domEvent's) is active from native's pointerdown to its pointerup / pointercancel. A touch is
// captured implicitly by its target, as UIKit and Android deliver a touch's moves to the view it began on (and as Chrome
// does for touch input: capture-probe): set just before pointerdown's listeners,
// so `hasPointerCapture` is true there. setPointerCapture / releasePointerCapture change the pending target;
// gotpointercapture / lostpointercapture fire when it is processed: before the next pointer event and after
// pointerup / pointercancel. Native keeps sending the touch's events to the element it began on (no retargeting).
// `down`: the element the touch began on (forms.js matches `:active` on it and its ancestors until the end)
export const pointer = { active: false, react: null, capture: null, pending: null, down: null };
const POINTER_ID = 1;
function processCapture(tree) {
  if (pointer.capture === pointer.pending) return;
  const was = pointer.capture, now = pointer.pending;
  pointer.capture = now;
  const fire = (el, name) => { if (el && el.fiber) segment(el, name, { pointerType: "touch" }, pathOf(el, tree), true, pointer.react, null); };
  fire(was, "onLostPointerCapture");
  if (pointer.capture === now) fire(now, "onGotPointerCapture");
}
function captureMembers(tree) {
  const check = (id) => {
    if (Number(id) !== POINTER_ID || !pointer.active) throw domError("NotFoundError", "No active pointer with the given id is found.");
  };
  return {
    setPointerCapture(id) {
      check(id);
      if (!this.isConnected) throw domError("InvalidStateError", "InvalidStateError");
      pointer.pending = this;
    },
    releasePointerCapture(id) {
      check(id);
      if (pointer.pending === this) pointer.pending = null;
    },
    hasPointerCapture(id) { return Number(id) === POINTER_ID && pointer.active && pointer.pending === this; },
  };
}
function domError(name, message) {
  if (typeof g.DOMException === "function") return new g.DOMException(message, name);
  const e = new Error(message);
  e.name = name;
  return e;
}
const POINTER_START = new Set(["onPointerDown"]), POINTER_END = new Set(["onPointerUp", "onPointerCancel"]);
const POINTER_STEP = new Set(["onPointerMove", "onPointerUp", "onPointerCancel"]);

/**
 * A native event at `inst` (one call of native's bubbling). `react(handler, event)` runs a React handler with the
 * event's priority. Returns native's bitmask (islands.js).
 */
export function dispatchNative(inst, name, payload, targetOf, tree, react) {
  if (payload.$nnRelatedPath) payload.relatedTarget = relatedTarget(payload.$nnRelatedPath, targetOf);
  const serial = payload.$nnEvent;
  if (serial != null && !(current && current.serial === serial && current.name === name) && payload.pointerType !== "mouse") {
    // a new pointer event from a touch: its capture state first
    if (POINTER_START.has(name)) {
      pointer.active = true;
      pointer.react = react;
      pointer.capture = pointer.pending = null;
      const t = targetOf(payload.$nnTarget, inst);
      if (t && t.localName) pointer.pending = pointer.down = t; // implicit capture
    } else if (POINTER_STEP.has(name) && pointer.active) processCapture(tree);
    if (POINTER_END.has(name) && pointer.active) {
      const r = dispatchEvent();
      pointer.pending = null;
      processCapture(tree);
      pointer.active = false;
      pointer.react = pointer.down = null;
      return r;
    }
  }
  return dispatchEvent();
  function dispatchEvent() { return dispatchOne(inst, name, payload, targetOf, tree, react); }
}
function dispatchOne(inst, name, payload, targetOf, tree, react) {
  const serial = payload.$nnEvent;
  activate(name);
  if (name === "onFocus") focused.el = targetOf(payload.$nnTarget, inst);
  else if (name === "onBlur" && focused.el === targetOf(payload.$nnTarget, inst)) focused.el = null;
  // enter/leave and scroll: each element is the target of its own event, as React and the DOM dispatch them. React's
  // enter/leave handlers come from a touch's over/out (REACT_ENTER_LEAVE); a mouse's hover (native's setHovered) sends
  // enter/leave alone, to exactly the elements it entered or left: those reach React's handlers here
  // (a stylus held above the screen hovers as a pen: Android's NNInput.hover)
  if (PER_ELEMENT.has(name)) return segment(inst, name, payload, [inst], true, name === "onScroll" || payload.pointerType === "mouse" || payload.pointerType === "pen" ? react : null, null);
  // no serial: an event that does not bubble (native's toggle, close, dialog cancel, command), or an older native: this element alone
  if (serial == null) { const t = targetOf(payload.$nnTarget, inst); return segment(t, name, payload, [inst], t === inst, react, null); }
  if (current && current.serial === serial && current.name === name) {
    if (current.done.has(inst.nnId)) return current.stopped ? STOP_PROPAGATION : 0;
    if (current.stopped) return STOP_PROPAGATION;
    return segment(inst, name, payload, pathOf(inst, tree), false, react, current); // above the last path's root
  }
  current = { serial, name, done: new Set(), stopped: false, prevented: !!payload.$nnPrevented, events: new Map() };
  const target = nativeTarget(payload, inst, targetOf);
  let path = target.localName ? pathOf(target, tree) : null;
  const atTarget = !!path && path.includes(inst);
  if (!atTarget) path = pathOf(inst, tree);
  return segment(target, name, payload, path, atTarget, react, current);
}
/** Native's last call of a bubbling event (id 0), made when the document has a listener of its type (syncDocumentEvents)
 *  and the bubbling reached the document's root unstopped: the window's bubbling listeners, after its capture ones when
 *  no element path took the event first (no element on it listens: native never called JS for it). A tap on content no
 *  island rendered targets a node in the nearest island element holding it, else document.body (nativeTarget). */
export function dispatchDocument(name, payload, targetOf, tree) {
  if (payload.$nnRelatedPath) payload.relatedTarget = relatedTarget(payload.$nnRelatedPath, targetOf);
  const serial = payload.$nnEvent;
  if (serial == null) return 0;
  let state = current && current.serial === serial && current.name === name ? current : null;
  if (state && state.stopped) return STOP_PROPAGATION;
  if (!state) state = current = { serial, name, done: new Set(), stopped: false, prevented: !!payload.$nnPrevented, events: new Map() };
  activate(name);
  const target = nativeTarget(payload, NO_ELEMENT, targetOf);
  if (target.localName && name === "onFocus") focused.el = target;
  else if (name === "onBlur" && focused.el === target) focused.el = null;
  const capture = !state.windowCaptured;
  state.windowCaptured = true;
  let ran = false;
  for (const type of domTypes(name)) {
    if (!DOC_TYPES.has(type) || state.stopped) continue;
    let e = state.events.get(type);
    if (!e) state.events.set(type, (e = domEvent(type, payload, target, target.fiber ? pathOf(target, tree) : target.$up ? [target, ...pathOf(target.$up, tree)] : [])));
    if (state.prevented) e.defaultPrevented = e.cancelable;
    e._stop = 0;
    if (capture) ran = documentCapture(e) || ran;
    if (e.bubbles && !e._stop && !state.docBubbled) ran = documentBubble(e) || ran;
    if (e.bubbles && !e._stop) ran = invokeWindowListeners(e, 3) || ran;
    if (e.defaultPrevented) state.prevented = true;
    if (e._stop && e.bubbles) state.stopped = true;
  }
  if (!ran) return state.stopped ? STOP_PROPAGATION : 0;
  return HANDLED | (state.stopped ? STOP_PROPAGATION : 0) | (state.prevented ? DEFAULT_PREVENTED : 0);
}
const NO_ELEMENT = {};
/** The window's then the document's capture listeners of `e` (a listener's stopPropagation on the window skips the
 *  document's). */
function documentCapture(e, react) {
  let ran = invokeWindowListeners(e, 1);
  if (e._stop) return ran;
  if (react) react();
  ran = invokeWindowListeners(e, 1, g.__nnDocument) || ran;
  if (!e._stop) ran = invokeWindowListeners(e, 1, g.__nnDocument?.documentElement) || ran;
  return (!e._stop && invokeWindowListeners(e, 1, g.__nnDocument?.body)) || ran;
}
/** <html>'s bubbling listeners, then the document's (<html> is the document's child on every path: its capture
 *  listeners run after the document's, documentCapture). React's handlers run before both here (its root is the
 *  document); in Chrome <html>'s bubbling ones come before React's, which only an `<html>` listener reading what a
 *  React handler did would see. */
function documentBubble(e) {
  let ran = invokeWindowListeners(e, 3, g.__nnDocument?.body);
  if (!e._stop) ran = invokeWindowListeners(e, 3, g.__nnDocument?.documentElement) || ran;
  return (!e._stop && invokeWindowListeners(e, 3, g.__nnDocument)) || ran;
}

/** The target of a native event. On content no island rendered (server children, the page), with a document listener
 *  for the event native sends the target's ancestors (`$nnPath`, target first): the target is then a node inside the
 *  nearest element an island rendered (its `contains`, `closest`, `isConnected` answer as for the real element: an
 *  outside-click hook's `menu.contains(e.target)`), or document.body when no island holds it (a tap on the page);
 *  otherwise `{nnId}`, as before. */
function nativeTarget(payload, inst, targetOf) {
  const t = targetOf(payload.$nnTarget, inst);
  if (t.localName || !payload.$nnPath) return t;
  for (const id of payload.$nnPath) {
    const up = targetOf(id, NO_ELEMENT);
    if (up.localName) return serverNode(t.nnId, up);
  }
  return g.__nnDocument ? g.__nnDocument.body : t;
}
// The other end of a mouse transition can also be server content, including the bare page.
function relatedTarget(path, targetOf) {
  return nativeTarget({ $nnTarget: path[0], $nnPath: path }, NO_ELEMENT, targetOf);
}
function serverNode(id, up) {
  const node = { nnId: id, $up: up, $nnServer: true, nodeType: 1, isConnected: true, parentNode: up, parentElement: up,
    get ownerDocument() { return g.__nnDocument; }, getRootNode: () => g.__nnDocument,
    hasAttribute: () => false, getAttribute: () => null, role: null, isContentEditable: false, matches: () => false, closest: (sel) => up.closest(sel),
    contains: (n) => n === node };
  return node;
}

function pathOf(inst, tree) {
  const path = [inst];
  for (let p = tree.hostParent(inst); p; p = tree.hostParent(p)) path.push(p);
  return path;
}

function segment(target, name, payload, path, atTarget, react, cur) {
  const state = cur || { stopped: false, prevented: !!payload.$nnPrevented, events: new Map(), done: null };
  if (state.done) for (const el of path) state.done.add(el.nnId);
  const types = domTypes(name);
  const eventTarget = atTarget ? path[0] : target;
  // a fullscreen native starts or ends (the controls' button, webkitEnterFullscreen(), requestFullscreen()): the video
  // document.fullscreenElement / exitFullscreen() ask native about (web/document.js), before any listener reads it
  if (name === FULLSCREEN && eventTarget && eventTarget.localName === "video") g.__nnFullscreenRequest = eventTarget;
  let ran = false;
  // the window's capture listeners, React's capture handlers (React's root is the document: its capture listener was
  // added first), then the document's own come first, once per native event: before the first element path native's
  // bubbling reaches (their bubbling ones: dispatchDocument, or below when a React handler stops the event)
  const windowCapture = !!cur && !state.windowCaptured && types.some((t) => DOC_TYPES.has(t));
  if (windowCapture) state.windowCaptured = true;
  // then React's capture handlers: React listens on its root, above every element of the island, to the last DOM type
  // (focusin for onFocus: after the focus event's own dispatch)
  const reactCapture = () => {
    for (let i = path.length - 1; i >= 0 && react && !state.stopped; i--) {
      const h = path[i].handlers && path[i].handlers[name + "Capture"];
      if (h) { ran = true; react(h, reactEvent(name, payload, eventTarget, path[i], state)); }
    }
  };
  // React listens to media events and invalid on the element itself (non-delegated), from its commit: at the target,
  // after the ancestors' capture listeners and before the target's listeners added later; its handlers along the path
  const reactFirst = !!react && MEDIA_NAMES.has(name);
  const reactAtTarget = reactFirst && (() => {
    let any = false;
    for (const el of path) {
      const h = !state.stopped && el.handlers && el.handlers[name];
      if (h) { any = true; react(h, reactEvent(name, payload, eventTarget, el, state)); }
    }
    return any;
  });
  // the DOM events (focus then focusin), each along the path
  let reactReaches = !!react;
  for (let t = 0; t < types.length; t++) {
    const type = types[t];
    if (state.stopped) break;
    let e = state.events.get(type);
    if (!e) state.events.set(type, (e = domEvent(type, payload, eventTarget, path)));
    if (state.prevented) e.defaultPrevented = e.cancelable;
    e._stop = 0;
    const last = t === types.length - 1;
    if (windowCapture && DOC_TYPES.has(type)) ran = documentCapture(e, last && reactCapture) || ran;
    else if (last && !e._stop) reactCapture();
    if (state.stopped) { reactReaches = false; break; }
    // a native event without a serial that reaches the document and window (a video's fullscreenchange): the window's
    // capture listeners before the path, its bubbling ones after it
    const toWindow = TO_WINDOW.has(type) && !state.windowDone;
    if (toWindow) { state.windowDone = true; ran = invokeWindowListeners(e, 1) || ran; }
    if (!e._stop) ran = propagate(e, path, atTarget, reactAtTarget) || ran;
    if (toWindow && !e._stop) ran = invokeWindowListeners(e, 3) || ran;
    if (e.defaultPrevented) state.prevented = true;
    if (e._stop) { reactReaches = false; if (e.bubbles) state.stopped = true; }
  }
  // React's handlers along the path, as React's root listener sees the event bubble to it (a media event: React's own
  // listener on the element, added at its commit, ran before the DOM listeners above, see `reactFirst`)
  if (reactReaches && !reactFirst) {
    const wasStopped = state.stopped;
    for (let i = 0; i < path.length && !state.stopped; i++) {
      const h = path[i].handlers && path[i].handlers[name];
      if (h) { ran = true; react(h, reactEvent(name, payload, eventTarget, path[i], state)); }
    }
    // a React handler stopped it: the document's own bubbling listeners still run (React's root listener is one of
    // them, the first), the window's do not; native's bubbling ends here (no id-0 call)
    if (state.stopped && !wasStopped && cur && !state.docBubbled) {
      state.docBubbled = true;
      for (const type of types) {
        const e = state.events.get(type);
        if (!e || !e.bubbles || !DOC_TYPES.has(type)) continue;
        e._stop = 0;
        ran = documentBubble(e) || ran;
        if (e.defaultPrevented) state.prevented = true;
      }
    }
    const enter = REACT_ENTER_LEAVE[name];
    if (enter) {
      const own = { stopped: false, prevented: false, events: new Map() };
      for (const el of name.endsWith("Over") ? [...path].reverse() : path) {
        if (own.stopped) break;
        if (payload.$nnRelatedPath?.includes(el.nnId)) continue;
        const h = el.handlers && el.handlers[enter];
        if (h) { ran = true; react(h, reactEvent(enter, payload, eventTarget, el, own)); }
      }
    }
  }
  if (!ran) return state.stopped ? STOP_PROPAGATION : 0;
  return HANDLED | (state.stopped ? STOP_PROPAGATION : 0) | (state.prevented ? DEFAULT_PREVENTED : 0);
}

/** React's synthetic event for one handler (a target JS did not render, server children, is `{nnId}`). */
function reactEvent(name, payload, target, currentTarget, state) {
  const types = domTypes(name);
  const nativeEvent = state.events.get(types[types.length - 1]) || null;
  const { $nnTarget, $nnPrevented, $nnEvent, $nnRelatedPath, ...fields } = payload;
  let own = false;
  return {
    ...pointerFields(nativeEvent),
    ...fields,
    type: types[types.length - 1] === "focusin" ? "focus" : types[types.length - 1] === "focusout" ? "blur" : types[types.length - 1],
    // the native event's (an onInvalid handler reads `cancelable`; onFocus / onInput / onBlur: false, Chrome + React 19)
    bubbles: bubblesType(types[types.length - 1], payload), cancelable: cancelableType(types[types.length - 1], payload),
    target,
    currentTarget,
    timeStamp: performance.now(),
    nativeEvent: nativeEvent || fields,
    get defaultPrevented() { return state.prevented; },
    // React listens to touchstart / touchmove passively (as to wheel): its handlers cannot prevent them, in Chrome too
    preventDefault() { if (PASSIVE.has(name)) own = true; else { state.prevented = true; if (nativeEvent && nativeEvent.cancelable) nativeEvent.defaultPrevented = true; } },
    isDefaultPrevented: () => own || state.prevented,
    stopPropagation() { state.stopped = true; },
    isPropagationStopped: () => state.stopped,
    persist() {},
  };
}
const POINTER_FIELDS = ["clientX", "clientY", "pageX", "pageY", "screenX", "screenY", "button", "buttons", "pointerId", "pointerType",
  "isPrimary", "altKey", "ctrlKey", "metaKey", "shiftKey", "detail", "relatedTarget", "key", "code", "touches", "targetTouches", "changedTouches"];
const PASSIVE = new Set(["onTouchStart", "onTouchMove", "onTouchStartCapture", "onTouchMoveCapture"]);
function pointerFields(e) {
  if (!e) return null;
  const out = {};
  for (const k of POINTER_FIELDS) if (k in e) out[k] = e[k];
  return out;
}

// ---- members -------------------------------------------------------------------------------------------------------

const ELEMENT_NODE = 1, TEXT_NODE = 3;
const kebab = (s) => s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
const camel = (s) => (s.startsWith("--") ? s : s.replace(/^-ms-/, "ms-").replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
const UNITLESS = new Set(["opacity", "zIndex", "flex", "flexGrow", "flexShrink", "fontWeight", "lineHeight", "order", "zoom", "scale", "aspectRatio", "columnCount", "orphans", "widows", "fillOpacity", "strokeOpacity", "strokeWidth", "gridRow", "gridColumn"]);
const cssValue = (k, v) => (v == null || v === false ? "" : typeof v === "number" && !UNITLESS.has(k) && !k.startsWith("--") && v !== 0 ? v + "px" : String(v));

/** The style an element has: React's `style` prop with what JS set over it (`null`: removed). */
export function effectiveStyle(props, jsStyle) {
  const out = { ...(props && props.style) };
  for (const k in jsStyle) { if (jsStyle[k] == null) delete out[k]; else out[k] = jsStyle[k]; }
  return out;
}

/** After a React commit of `newProps`: what JS set that React now sets itself is React's again (as in a DOM, where
 *  React writes only the attributes and style properties that changed); the props to send instead of `changed`. */
export function reconcileJsProps(inst, oldProps, newProps, changed) {
  if (inst.attrs && changed) for (const k in changed) delete inst.attrs[ATTR_NAMES[k] || k.toLowerCase()];
  const js = inst.dom && inst.dom.jsStyle;
  if (!js || !changed || !("style" in changed)) return changed;
  const a = (oldProps && oldProps.style) || {}, b = (newProps && newProps.style) || {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) delete js[k];
  changed.style = effectiveStyle(newProps, js);
  return changed;
}
/** An inline style's text as its `cssText` reads (`color: red; padding: 4px;`). */
export const styleText = (style) => Object.entries(style).map(([k, v]) => `${k.startsWith("--") ? k : kebab(k)}: ${cssValue(k, v)};`).join(" ");
const ATTR_NAMES = { className: "class", htmlFor: "for", tabIndex: "tabindex", readOnly: "readonly", maxLength: "maxlength" };

function styleDeclaration(inst, sendStyle) {
  const read = () => effectiveStyle(inst.props, inst.dom.jsStyle);
  // a change of the style attribute's text is a MutationObserver "style" record (web/mutation-observer.js)
  const send = (el, style, before) => { sendStyle(el, style); if (before != null && styleText(style) !== before) attributeChanged(el, "style", before || null, ""); };
  const write = (k, v) => {
    const js = inst.dom.jsStyle;
    const value = v === "" || v == null ? null : String(v);
    // Layout effects often clear variables that were never set. Don't send an
    // empty style across the bridge or dirty layout before the next measurement.
    // A script override takes precedence, even when restoring the React value.
    if (js && Object.prototype.hasOwnProperty.call(js, k)) {
      if (js[k] === value) return;
    } else {
      const style = inst.props && inst.props.style;
      if (value === null ? !style || !Object.prototype.hasOwnProperty.call(style, k) : style && style[k] === value) return;
    }
    const before = observing(inst) ? styleText(read()) : null;
    (js || (inst.dom.jsStyle = {}))[k] = value;
    send(inst, read(), before);
  };
  const api = {
    setProperty(name, value) { write(camel(String(name)), value); },
    removeProperty(name) { const k = camel(String(name)); const old = cssValue(k, read()[k]); write(k, null); return old; },
    getPropertyValue(name) { const k = camel(String(name)); return cssValue(k, read()[k]); },
    getPropertyPriority: () => "",
    item(i) { return Object.keys(read()).map((k) => (k.startsWith("--") ? k : kebab(k)))[i] ?? ""; },
    get length() { return Object.keys(read()).length; },
    get cssText() { return styleText(read()); },
    set cssText(text) {
      const before = observing(inst) ? styleText(read()) : null;
      const js = inst.dom.jsStyle = {};
      for (const k of Object.keys((inst.props && inst.props.style) || {})) js[k] = null;
      for (const decl of String(text).split(";")) {
        const i = decl.indexOf(":");
        if (i > 0) js[camel(decl.slice(0, i).trim())] = decl.slice(i + 1).trim();
      }
      send(inst, read(), before);
    },
  };
  return new Proxy(api, {
    get(t, k) { return typeof k !== "string" || k in t ? t[k] : cssValue(k, read()[k]); },
    set(t, k, v) { if (k === "cssText") t.cssText = v; else if (typeof k === "string") write(k, v); return true; },
  });
}

export function tokenList(inst, tree) {
  const get = () => String(tree.attribute(inst, "class") || "").split(/\s+/).filter(Boolean);
  const set = (list) => tree.setAttribute(inst, "class", [...new Set(list)].join(" "));
  const api = {
    add(...names) { set([...get(), ...names.map(String)]); },
    remove(...names) { const drop = new Set(names.map(String)); set(get().filter((c) => !drop.has(c))); },
    toggle(name, force) {
      const has = get().includes(String(name));
      const on = force === undefined ? !has : !!force;
      if (on !== has) on ? api.add(name) : api.remove(name);
      return on;
    },
    contains: (name) => get().includes(String(name)),
    replace(a, b) { const list = get(); const i = list.indexOf(String(a)); if (i < 0) return false; list[i] = String(b); set(list); return true; },
    item: (i) => get()[i] ?? null,
    supports: () => true,
    forEach(fn, self) { get().forEach(fn, self); },
    entries: () => get().entries(), keys: () => get().keys(), values: () => get().values(),
    get length() { return get().length; },
    get value() { return get().join(" "); },
    set value(v) { tree.setAttribute(inst, "class", String(v)); },
    toString() { return get().join(" "); },
    [Symbol.iterator]() { return get()[Symbol.iterator](); },
  };
  return api;
}

export function dataset(inst, tree) {
  const names = () => {
    const own = [...Object.keys(inst.props || {}), ...Object.keys(inst.attrs || {})].filter((k) => k.startsWith("data-") && tree.attribute(inst, k) != null);
    return [...new Set(own)].map((k) => k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
  };
  return new Proxy({}, {
    get(_, k) { if (typeof k !== "string") return undefined; const v = tree.attribute(inst, "data-" + kebab(k)); return v == null || v === false ? undefined : String(v); },
    set(_, k, v) { tree.setAttribute(inst, "data-" + kebab(String(k)), String(v)); return true; },
    deleteProperty(_, k) { tree.setAttribute(inst, "data-" + kebab(String(k)), null); return true; },
    has(_, k) { return typeof k === "string" && tree.attribute(inst, "data-" + kebab(k)) != null; },
    ownKeys: () => names(),
    getOwnPropertyDescriptor(_, k) { const v = this.get(_, k); return v === undefined ? undefined : { value: v, enumerable: true, configurable: true, writable: true }; },
  });
}

/** An array as a NodeList / HTMLCollection reads (`list.item(i)`: react-virtuoso measures `el.children.item(i)`). */
export const nodeList = (list) => Object.defineProperty(list, "item", { value: (i) => list[i] ?? null });

/** Text instances: DOM text nodes (`childNodes`, `textContent`, a TreeWalker's SHOW_TEXT). */
export function TextNode(id, text, fiber) { this.nnId = id; this.text = text; this.fiber = fiber; }
TextNode.prototype = Object.create(Object.prototype, Object.getOwnPropertyDescriptors({
  nodeType: TEXT_NODE, nodeName: "#text",
  get data() { return this.text; },
  get nodeValue() { return this.text; },
  get textContent() { return this.text; },
  get parentNode() { return treeRef.hostParent(this); },
  get parentElement() { return treeRef.hostParent(this); },
  get nextSibling() { return sibling(this, 1); },
  get previousSibling() { return sibling(this, -1); },
  get isConnected() { return !!treeRef.hostParent(this); },
  get ownerDocument() { return g.__nnDocument; },
  getRootNode() { if (this.isConnected) return g.__nnDocument; let top = this; for (let p = treeRef.hostParent(top); p; p = treeRef.hostParent(p)) top = p; return top; },
}));
let treeRef = null;

// the node children of a host fiber (elements and texts, through components and fragments; not into portals)
const HOST = 5, HOST_TEXT = 6;
/** A portal that is a server-children slot's client island (islands.js `portalIsland`: client components a Server
 *  Component passed as children into a client one): in the DOM those are inside the slot's element, so the node tree
 *  walks through it (cmdk finds its items with `list.querySelectorAll`, an item `closest()` its group). Other portals
 *  (a dialog's) stay out of their parent's subtree, as the DOM's portals into <body>. */
export function slotPortal(f) {
  const p = f.tag === 4 && f.return;
  return !!(p && p.tag === HOST && p.stateNode && p.stateNode.localName === "nn-slot");
}
/** The current one of a fiber and its alternate (React's findCurrentFiberUsingSlowPath). An instance keeps the fiber
 *  of its last commitUpdate, and a re-render that bails out on it while its subtree changes leaves both copies with
 *  children whose `return` is their own: only the way up to the root tells which tree is committed (cmdk scrolled to
 *  its selected item in the stale one and found none: islands-leftovers). From a current fiber, `child` / `sibling`
 *  reach only current fibers; `return` can point at either copy, so walks down keep their own way back up. */
export function liveFiber(fiber) {
  const alt = fiber && fiber.alternate;
  if (!alt) return fiber;
  let a = fiber, b = alt;
  for (;;) {
    const pa = a.return;
    if (!pa) break;
    const pb = pa.alternate;
    if (!pb) { if (!pa.return) break; a = b = pa.return; continue; }
    if (pa.child === pb.child) {
      for (let c = pa.child; c; c = c.sibling) { if (c === a) return fiber; if (c === b) return alt; }
      return fiber;
    }
    if (a.return !== b.return) { a = pa; b = pb; continue; }
    const p = [pa, pb].find((p) => { for (let c = p.child; c; c = c.sibling) if (c === a || c === b) return true; return false; });
    if (!p) return fiber;
    let mine = false;
    for (let c = p.child; c; c = c.sibling) if (c === a) mine = true;
    const q = p === pa ? pb : pa;
    if (mine) { a = p; b = q; } else { b = p; a = q; }
  }
  return a.tag === 3 && a.stateNode && a.stateNode.current !== a ? alt : fiber;
}
/** The node children of the current fiber `fiber`: its host fibers (elements; texts too with `texts`) through
 *  components, fragments and slot portals, in React's order. */
export function childFibers(fiber, texts) {
  const out = [], up = [];
  for (let f = fiber.child; f; ) {
    if ((f.tag === HOST && f.stateNode && f.stateNode.localName) || (texts && f.tag === HOST_TEXT && f.stateNode)) out.push(f);
    else if (f.child && (f.tag !== 4 || slotPortal(f))) { up.push(f); f = f.child; continue; }
    while (f && !f.sibling) f = up.pop();
    f = f && f.sibling;
  }
  return out;
}
function childNodesOfFiber(fiber) {
  fiber = liveFiber(fiber);
  if (!fiber) return [];
  const inst = fiber.stateNode;
  let out = childFibers(fiber, true).map((f) => f.stateNode);
  // children a script's text replaced (forms.js setText) are gone; its own text node is the element's last child
  if (inst && inst.$replaced) { out = out.filter((c) => !c.$gone); if (inst.$text) out.push(inst.$text); }
  return inst && inst.$moved ? movedOrder(inst, out) : out;
}
/** `list` (an element's children in React's order) after the moves a script made (`appendChild` of a child: cmdk sorts
 *  its items so): the moved ones last, in the order they were moved, as the DOM has them. */
export function movedOrder(parent, list) {
  const moved = parent.$moved.filter((c) => list.includes(c));
  return moved.length ? [...list.filter((c) => !moved.includes(c)), ...moved] : list;
}
// the fiber whose node children `node` is among: its host parent's, or the island root / portal it sits in
function containerFiber(node) {
  for (let f = node.fiber && node.fiber.return; f; f = f.return) if ((f.tag === HOST && f.stateNode && f.stateNode.localName) || f.tag === 3 || (f.tag === 4 && !slotPortal(f))) return f;
  return null;
}
// The last container's node children and their indices, so walking them (nextSibling, a TreeWalker) is O(n), not a
// list per step: until the tree changes (domChanged: a commit, a script's appendChild or text)
let siblings = null;
export function domChanged() { siblings = null; geometryChanged(); }
function sibling(node, step) {
  const c = containerFiber(node);
  if (!c) return null;
  const key = c.tag === HOST ? c.stateNode : c.stateNode || c;
  if (!siblings || siblings.key !== key) {
    const list = childNodesOfFiber(c.tag === HOST ? c.stateNode.fiber : c);
    siblings = { key, list, at: new Map(list.map((n, i) => [n, i])) };
  }
  const i = siblings.at.get(node);
  return i === undefined ? null : siblings.list[i + step] || null;
}
function elementSibling(node, step) {
  for (let n = sibling(node, step); n; n = sibling(n, step)) if (n.nodeType === ELEMENT_NODE) return n;
  return null;
}
function textOf(node) {
  if (node.nodeType === TEXT_NODE) return node.text;
  let s = node.localName === "nn-slot" ? slotText(node) : "";
  for (const c of childNodesOfFiber(node.fiber)) s += textOf(c);
  return s;
}
// A slot's server-rendered text: native renders a Server Component's children (formOp "slot": their server tree, as
// web-proxy.js reads it); in the DOM it is the element's text (cmdk names an item by its textContent: an item whose
// label is server children). Its client islands' text is their own content, its children here (slotPortal). Read
// only when asked, so a slot's text costs nothing until code reads it.
function slotTree(node) {
  const id = Number(treeRef.attribute(node, "slot"));
  const json = id && g.__nn && g.__nn.formOp ? g.__nn.formOp("slot", id, "") : "";
  try { return json ? [].concat(JSON.parse(json)) : []; } catch { return []; }
}
/** The tag name of an element as a page's code sees it. A ref to a JS `nn-slot` (asChild over server children: Radix's
 *  Slot, Ark's asChild, Base UI's render) stands for the one server element it shows, as the clone is in a DOM: native
 *  answers its ops for that element (NNFormsBridge), and its tag is that element's (an `<a>`: "A"). */
export function tagOf(node) {
  if (node.localName !== "nn-slot") return node.localName.toUpperCase();
  const shown = slotTree(node).filter((n) => typeof n !== "string" || n.trim());
  const el = shown.length === 1 && shown[0] && shown[0].$nnEl;
  return (el && typeof el.tag === "string" && !el.module ? el.tag : node.localName).toUpperCase();
}
function slotText(node) {
  const tree = slotTree(node);
  const text = (n) => (typeof n === "string" ? n : n && n.$nnEl && !n.$nnEl.module ? [].concat(n.$nnEl.props && n.$nnEl.props.children || []).map(text).join("") : "");
  return tree.map(text).join("");
}
// ancestors from the top: [container fiber, …, node]
function lineage(node) {
  const out = [node];
  for (let c = containerFiber(node); c; c = c.tag === HOST ? containerFiber(c.stateNode) : null) out.unshift(c.tag === HOST ? c.stateNode : c);
  return out;
}
function compare(a, b) {
  if (a === b) return 0;
  const la = lineage(a), lb = lineage(b);
  if (la[0] !== lb[0]) return 1 | 32 | (a.nnId < b.nnId ? 4 : 2); // DISCONNECTED | IMPLEMENTATION_SPECIFIC
  let i = 0;
  while (i < la.length && i < lb.length && la[i] === lb[i]) i++;
  if (i === la.length) return 16 | 4; // b is inside a: CONTAINED_BY | FOLLOWING
  if (i === lb.length) return 8 | 2; // a is inside b: CONTAINS | PRECEDING
  const parent = la[i - 1];
  const list = childNodesOfFiber(parent.fiber || parent);
  return list.indexOf(la[i]) < list.indexOf(lb[i]) ? 4 : 2;
}

/** Property descriptors for the element prototype (forms.js), over its tree helpers. */
export function domMembers(tree, sync, sendStyle) {
  treeRef = tree;
  return Object.assign(Object.getOwnPropertyDescriptors({
    nodeType: ELEMENT_NODE,
    get nodeName() { return tagOf(this); },
    get className() { return String(tree.attribute(this, "class") ?? ""); },
    set className(v) { tree.setAttribute(this, "class", String(v)); },
    // the id attribute, as Chrome's (the runtime's own identity of an element is `nnId`)
    get id() { return String(tree.attribute(this, "id") ?? ""); },
    set id(v) { tree.setAttribute(this, "id", String(v)); },
    get classList() { const d = domState(this); return d.classList || (d.classList = tokenList(this, tree)); },
    get dataset() { const d = domState(this); return d.dataset || (d.dataset = dataset(this, tree)); },
    get style() { const d = domState(this); return d.style || (d.style = styleDeclaration(this, sendStyle)); },
    toggleAttribute(name, force) {
      const has = this.hasAttribute(name);
      const on = force === undefined ? !has : !!force;
      if (on !== has) tree.setAttribute(this, name, on ? "" : null);
      return on;
    },
    get childNodes() { return nodeList(childNodesOfFiber(this.fiber)); },
    get firstChild() { return childNodesOfFiber(this.fiber)[0] || null; },
    get lastChild() { const l = childNodesOfFiber(this.fiber); return l[l.length - 1] || null; },
    hasChildNodes() { return childNodesOfFiber(this.fiber).length > 0; },
    get nextSibling() { return sibling(this, 1); },
    get previousSibling() { return sibling(this, -1); },
    get nextElementSibling() { return elementSibling(this, 1); },
    get previousElementSibling() { return elementSibling(this, -1); },
    get textContent() { return textOf(this); },
    get innerText() { return textOf(this); },
    compareDocumentPosition(other) { return other ? compare(this, other) : 1; },
    isSameNode(other) { return other === this; },
    getAnimations() { return []; }, // native plays CSS animations; none is a JS Animation
    addEventListener(type, callback, options) { addListener(this, type, callback, options, sync); },
    removeEventListener(type, callback, options) { removeListener(this, type, callback, options); },
    dispatchEvent(event) { return dispatchScripted(this, event, tree); },
  }), ownerMembers(tree), Object.getOwnPropertyDescriptors(captureMembers(tree)));
}

/** `ownerDocument` and `getRootNode()` of an island's nodes: document-lite (runtime/web/document.js, the same object
 *  every time), as the page's document owns every element; a node no longer connected has its top ancestor as its root
 *  (DOM §4.4). `ownerDocument.defaultView` is the window with the DOM classes `instanceof` tests (dnd-kit's
 *  `getWindow(target).HTMLElement`, floating-ui's `getWindow(node).Element`). */
function ownerMembers(tree) {
  return Object.getOwnPropertyDescriptors({
    get ownerDocument() { return g.__nnDocument; },
    getRootNode() {
      if (this.isConnected) return g.__nnDocument;
      let top = this;
      for (let p = tree.hostParent(top); p; p = tree.hostParent(p)) top = p;
      return top;
    },
  });
}

// ---- document.createTreeWalker -------------------------------------------------------------------------------------

export const NodeFilter = Object.freeze({ FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 0x1,
  SHOW_ATTRIBUTE: 0x2, SHOW_TEXT: 0x4, SHOW_CDATA_SECTION: 0x8, SHOW_PROCESSING_INSTRUCTION: 0x40, SHOW_COMMENT: 0x80, SHOW_DOCUMENT: 0x100,
  SHOW_DOCUMENT_TYPE: 0x200, SHOW_DOCUMENT_FRAGMENT: 0x400 });

/** A TreeWalker over an island's elements (and texts with SHOW_TEXT), as DOM's: nextNode/previousNode skip what the
 *  filter skips and do not enter what it rejects; parentNode/firstChild/lastChild/next-/previousSibling likewise. */
export function createTreeWalker(root, whatToShow = 0xffffffff, filter = null) {
  const kids = (n) => (n.nodeType === TEXT_NODE ? [] : childNodesOfFiber(n.fiber));
  const parent = (n) => (n === root ? null : treeRef.hostParent(n));
  const accept = (n) => {
    const bit = n.nodeType === TEXT_NODE ? 0x4 : 0x1;
    if (!(whatToShow & bit)) return 3;
    const f = typeof filter === "function" ? filter : filter && filter.acceptNode ? (x) => filter.acceptNode(x) : null;
    return f ? Number(f(n)) || 1 : 1;
  };
  const next = (n) => { // the next node in document order inside root
    while (n && n !== root) { const s = sibling(n, 1); if (s) return s; n = parent(n); }
    return null;
  };
  const walker = {
    root, whatToShow, filter, currentNode: root,
    nextNode() {
      let n = this.currentNode, result = 1;
      for (;;) {
        const k = result !== 2 ? kids(n) : [];
        n = k.length ? k[0] : next(n);
        if (!n) return null;
        result = accept(n);
        if (result === 1) return (this.currentNode = n);
      }
    },
    previousNode() {
      let n = this.currentNode;
      while (n && n !== root) {
        let s = sibling(n, -1);
        while (s) {
          let r = accept(s);
          while (r !== 2 && kids(s).length) { const k = kids(s); s = k[k.length - 1]; r = accept(s); }
          if (r === 1) return (this.currentNode = s);
          n = s;
          s = sibling(n, -1);
        }
        n = parent(n);
        if (!n || n === root) return null;
        if (accept(n) === 1) return (this.currentNode = n);
      }
      return null;
    },
    parentNode() {
      for (let n = parent(this.currentNode); n; n = parent(n)) if (accept(n) === 1) return (this.currentNode = n);
      return null;
    },
    firstChild() { return this._child(true); },
    lastChild() { return this._child(false); },
    _child(first) {
      const stack = [...kids(this.currentNode)];
      if (!first) stack.reverse();
      while (stack.length) {
        const n = stack.shift();
        const r = accept(n);
        if (r === 1) return (this.currentNode = n);
        if (r === 3) { const k = kids(n); stack.unshift(...(first ? k : k.reverse())); }
      }
      return null;
    },
    nextSibling() { return this._sibling(1); },
    previousSibling() { return this._sibling(-1); },
    _sibling(step) {
      for (let n = this.currentNode; n && n !== root; n = parent(n)) {
        for (let s = sibling(n, step); s; s = sibling(s, step)) if (accept(s) === 1) return (this.currentNode = s);
        if (parent(n) && accept(parent(n)) === 1) return null;
      }
      return null;
    },
  };
  return walker;
}
