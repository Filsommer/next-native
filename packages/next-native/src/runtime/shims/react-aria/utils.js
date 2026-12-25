// Shared pieces of the react-aria-components shims (SPEC §10.1): React Aria's component conventions without its DOM
// hooks (usePress, useFocusRing, FocusScope, useOverlayPosition, the collection builder's hidden portal…):
//   * contexts with slots: a parent hands its parts props through `XContext` (`{slots: {close: {...}, [DEFAULT_SLOT]: {}}}`),
//     a part takes them with useContextProps (the part's own props win; handlers chain; className joins);
//   * render props: className / style / children as functions of the part's state (`{isPressed, isSelected, …,
//     defaultClassName}`), and `data-rac` on every element;
//   * state as `data-*` attributes the way React Aria writes them (`data-selected="true"`, absent when false): shadcn's
//     aria styles match `[data-selected="true"]` and `[data-pressed]`;
//   * press events (`onPress`, `onPressStart`, …): native's click and pointer events; a touch never hovers (React Aria
//     ignores emulated mouse events too); focus as native reports it.
// The overlays, collections and controls modules build the components on these.
import { createContext, createElement, useCallback, useContext, useId as useReactId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { REACT_EVENT_PROPS } from "../../event-names.js";

export const DEFAULT_SLOT = Symbol("default");
const dev = process.env.NODE_ENV !== "production";
const warned = new Set();

/** Dev: one console warning per approximation (dev overlay's log, `next-native logs`). */
export function approximate(key, message) {
  if (!dev || warned.has(key)) return;
  warned.add(key);
  console.warn(`next-native: ${message} (React Aria shim, SPEC §10.1)`);
}

/** `<Provider values={[[Ctx, value], …]}>`: nested context providers (React Aria's Provider). */
export function Provider({ values, children }) {
  let out = children;
  for (let i = values.length - 1; i >= 0; i--) out = createElement(values[i][0].Provider, { value: values[i][1] }, out);
  return out;
}

export function useSlottedContext(context, slot) {
  const ctx = useContext(context);
  if (slot === null) return null; // an explicit null slot opts out of the context
  if (ctx && typeof ctx === "object" && "slots" in ctx && ctx.slots) {
    const v = ctx.slots[slot || DEFAULT_SLOT];
    if (!v) throw new Error(slot ? `Invalid slot "${slot}".` : "A slot prop is required.");
    return v;
  }
  return ctx;
}

const isHandler = (k, v) => typeof v === "function" && k.length > 2 && k[0] === "o" && k[1] === "n" && k[2] >= "A" && k[2] <= "Z";

/** React Aria's mergeProps: rightmost wins, except handlers (all run, left first), className (joined), ids (the
 *  rightmost), refs (both). */
export function mergeProps(...list) {
  const out = {};
  for (const p of list) {
    if (!p) continue;
    for (const k in p) {
      const v = p[k];
      const prev = out[k];
      if (isHandler(k, v) && typeof prev === "function") out[k] = (...args) => { prev(...args); v(...args); };
      else if (k === "className" && typeof prev === "string" && typeof v === "string") out[k] = prev + " " + v;
      else if (k === "ref" && prev && v) out[k] = mergeRefs(prev, v);
      else if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

export function mergeRefs(...refs) {
  const live = refs.filter(Boolean);
  if (live.length <= 1) return live[0];
  return (value) => {
    for (const r of live) {
      if (typeof r === "function") r(value);
      else r.current = value;
    }
  };
}

/** A part's props: its context's (by `slot`) merged under its own; returns [props, ref]. */
export function useContextProps(props, ref, context) {
  const ctx = useSlottedContext(context, props.slot) || {};
  const { ref: ctxRef, ...ctxProps } = ctx;
  const merged = mergeProps(ctxProps, props);
  if (ctxProps.style && props.style && typeof ctxProps.style === "object" && typeof props.style === "object") merged.style = { ...ctxProps.style, ...props.style };
  return [merged, useMemo(() => mergeRefs(ref, ctxRef), [ref, ctxRef])];
}

/** className / style / children of a part, each maybe a function of its state; `data-rac` as React Aria adds. */
export function useRenderProps({ className, style, children, defaultClassName, defaultChildren, defaultStyle, values }) {
  const cls = typeof className === "function" ? className({ ...values, defaultClassName }) : className;
  const st = typeof style === "function" ? style({ ...values, defaultStyle: defaultStyle || {} }) : style;
  const kids = typeof children === "function" ? children({ ...values, defaultChildren }) : children == null ? defaultChildren : children;
  return {
    className: cls ?? defaultClassName,
    style: st || defaultStyle ? { ...defaultStyle, ...st } : undefined,
    children: kids ?? defaultChildren,
    "data-rac": "",
  };
}

/** `composeRenderProps(value, wrap)`: a render prop that wraps the user's value (or its result). */
export function composeRenderProps(value, wrap) {
  return (renderProps) => wrap(typeof value === "function" ? value(renderProps) : value, renderProps);
}

/** React Aria writes state attributes as `data-x={flag || undefined}`: "true" when set, absent otherwise. */
export const on = (b) => (b ? "true" : undefined);

// DOM props React Aria passes through (filterDOMProps with global: true): ids, data-*, aria-*, the global attributes,
// and the element's own events (handled by the part): filterDOMProps' 34 (click, aux click, context menu, double click,
// mouse, touch, pointer and its capture pair, scroll, wheel, animation, transition) and the keyboard, focus, clipboard,
// drag, form and load / error events the shim's parts passed before, each a React event name (event-names.js) and its
// Capture form. Not React Aria's own handlers that share a DOM event's name or prefix (Menu onClose, the table's onResize,
// onSelectionChange, onFocusChange), nor the media / dialog / toggle events.
const DOM_EVENTS = new Set([...REACT_EVENT_PROPS].filter((k) => /^on(Click|AuxClick|ContextMenu|DoubleClick|Mouse\w+|Touch\w+|Pointer\w+|GotPointerCapture|LostPointerCapture|Scroll|Wheel|Animation\w+|Transition\w+|Key\w+|Focus|Blur|Copy|Cut|Paste|Drag\w*|Drop|Input|BeforeInput|Change|Submit|Reset|Invalid|Composition\w+|Select|Load|Error)(Capture)?$/.test(k)));
const GLOBAL = new Set(["id", "dir", "lang", "hidden", "inert", "translate", "title", "role", "tabIndex", "itemProp", "itemScope",
  "itemType", "itemID", "itemRef", "nonce", "draggable", "spellCheck", "contentEditable", "suppressContentEditableWarning", "suppressHydrationWarning"]);
export function domProps(props, { events = true, extra } = {}) {
  const out = {};
  for (const k in props) {
    if (k.startsWith("data-") || k.startsWith("aria-") || k.startsWith("$nn") || GLOBAL.has(k) || (extra && extra.has(k))
      || (events && DOM_EVENTS.has(k) && typeof props[k] === "function")) out[k] = props[k];
  }
  return out;
}

/** React Aria's useId: an id that stays the same across renders (the given one wins). */
export function useId(given) {
  const auto = useReactId();
  return given || "react-aria" + auto.replace(/:/g, "");
}

/** React Aria's useSlot: [a ref for the slotted part (a Label), whether it rendered]; `initial`: before it has. */
export function useSlot(initial = true) {
  const [has, setHas] = useState(initial);
  const ran = useRef(false);
  const ref = useCallback((el) => { ran.current = true; setHas(!!el); }, []);
  useLayoutEffect(() => { if (!ran.current) setHas(false); }, []);
  return [ref, has];
}

// ---- interactions: press, focus ---------------------------------------------------------------------------------

/** A PressEvent (React Aria's shape) from a native click / pointer event. */
export function pressEvent(type, e, target) {
  const pointerType = e && (e.pointerType || (e.nativeEvent && e.nativeEvent.pointerType)) || (e && e.type === "keydown" ? "keyboard" : "touch");
  let propagate = false;
  return {
    type, pointerType, target: target || (e && e.currentTarget), shiftKey: !!(e && e.shiftKey), ctrlKey: !!(e && e.ctrlKey),
    metaKey: !!(e && e.metaKey), altKey: !!(e && e.altKey), x: e && e.clientX, y: e && e.clientY, key: e && e.key,
    continuePropagation() { propagate = true; },
    get shouldStopPropagation() { return !propagate; },
  };
}

// a DialogTrigger / MenuTrigger / TooltipTrigger hands its press props to the first pressable inside (React Aria's
// PressResponder); overlays clear it for their content
export const PressResponderContext = createContext(null);
export function PressResponder({ children, ...props }) {
  return createElement(PressResponderContext.Provider, { value: props }, children);
}
export const ClearPressResponder = ({ children }) => createElement(PressResponderContext.Provider, { value: null }, children);

/**
 * usePress: `onPress` / `onPressStart` / `onPressEnd` / `onPressChange` / `onPressUp` (and the deprecated onClick) on
 * native's click and pointer events; `isPressed` follows the finger only when someone reads it (a press-phase handler
 * or a render function), so a plain button adds no pointer listeners.
 */
export function usePress(props, { readsPressed = false } = {}) {
  const responder = useContext(PressResponderContext);
  const p = responder ? mergeProps(responder, props) : props;
  const { isDisabled, onPress, onPressStart, onPressEnd, onPressChange, onPressUp, onClick, isPressed: forced } = p;
  const [pressed, setPressed] = useState(false);
  const latest = useRef(p);
  latest.current = p;
  const tracks = readsPressed || !!(onPressStart || onPressEnd || onPressChange || onPressUp);
  const pressProps = {
    onClick: (e) => {
      const q = latest.current;
      if (q.isDisabled) return;
      if (q.onClick) q.onClick(e);
      const ev = pressEvent("press", e);
      if (q.onPress) q.onPress(ev);
      // React Aria stops a press at its pressable (a Checkbox in a Row, a Button in a ListBoxItem: the outer part does
      // not press too) unless a handler called continuePropagation()
      if (ev.shouldStopPropagation && e && typeof e.stopPropagation === "function") e.stopPropagation();
    },
  };
  if (tracks) {
    const end = (e, up) => {
      const q = latest.current;
      setPressed(false);
      if (up && q.onPressUp) q.onPressUp(pressEvent("pressup", e));
      if (q.onPressEnd) q.onPressEnd(pressEvent("pressend", e));
      if (q.onPressChange) q.onPressChange(false);
    };
    pressProps.onPointerDown = (e) => {
      const q = latest.current;
      if (q.isDisabled) return;
      setPressed(true);
      if (q.onPressStart) q.onPressStart(pressEvent("pressstart", e));
      if (q.onPressChange) q.onPressChange(true);
    };
    pressProps.onPointerUp = (e) => { if (!latest.current.isDisabled) end(e, true); };
    pressProps.onPointerCancel = (e) => end(e, false);
  }
  return { pressProps, isPressed: !!forced || pressed, responder };
}

/** useFocusRing: focus as native reports it; focus is visible only after a key press (a touch is a pointer). */
let keyboardModality = false;
export function useFocusRing({ within = false } = {}) {
  const [focused, setFocused] = useState(false);
  const focusProps = within
    ? { onFocus: () => setFocused(true), onBlur: () => setFocused(false) }
    : {
      onFocus: (e) => { if (!e || e.target === e.currentTarget || !e.currentTarget) setFocused(true); },
      onBlur: (e) => { if (!e || e.target === e.currentTarget || !e.currentTarget) setFocused(false); },
      onKeyDown: () => { keyboardModality = true; },
    };
  return { focusProps, isFocused: focused, isFocusVisible: focused && keyboardModality };
}
// a pointer press ends keyboard modality (React Aria's global listeners); here: any press on a shim part
export const pointerModality = () => { keyboardModality = false; };

// ---- state ------------------------------------------------------------------------------------------------------

/** Controlled when `value` is not undefined; `set` calls `onChange` and updates the uncontrolled value. */
export function useControlled(value, defaultValue, onChange) {
  const [inner, setInner] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const latest = useRef(onChange);
  latest.current = onChange;
  const set = useCallback((next) => {
    if (!controlled) setInner(next);
    if (latest.current) latest.current(next);
  }, [controlled]);
  return [current, set];
}

/** useOverlayTriggerState: `{isOpen, setOpen, open, close, toggle}`. */
export function useOverlayTriggerState(props) {
  const [isOpen, setIsOpen] = useControlled(props.isOpen, props.defaultOpen ?? false, props.onOpenChange);
  return useMemo(() => ({
    isOpen: !!isOpen,
    setOpen: (v) => { if (!!v !== !!isOpen) setIsOpen(!!v); },
    open: () => { if (!isOpen) setIsOpen(true); },
    close: () => { if (isOpen) setIsOpen(false); },
    toggle: () => setIsOpen(!isOpen),
  }), [isOpen, setIsOpen]);
}

/** Text of a React node (labels for menus and selects). */
export function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && node.props) return textOf(node.props.children);
  return "";
}

/** A Set of keys from React Aria's `Selection` ("all" or an iterable). */
export const keySet = (v) => (v === "all" ? "all" : new Set(v == null ? [] : typeof v === "string" || typeof v === "number" ? [v] : v));

/** The element of a part: `tag`, or the user's `render(props, values)` (React Aria 1.14+'s render prop); `children`
 *  (when given) replace the props' own. */
export function element(tag, props, render, values, children) {
  const p = arguments.length > 4 ? { ...props, children } : props;
  if (typeof render === "function") return render(p, values);
  return createElement(tag, p);
}

/** The only child element of a Pressable / Focusable / trigger wrapper. */
export function onlyChild(children) {
  const c = Array.isArray(children) ? children.find((x) => x && x.props) : children;
  return c && c.props ? c : null;
}

// ---- links: React Aria's RouterProvider (client-side navigation for Link, MenuItem / ListBoxItem hrefs) ----
export const RouterContext = createContext(null);
export function RouterProvider({ navigate, useHref, children }) {
  return createElement(RouterContext.Provider, { value: { navigate, useHref } }, children);
}
/** A link's click: the router navigates (React Aria's openLink) unless it opens elsewhere or a modifier is held. */
export function useLinkNavigation(href, routerOptions, target) {
  const router = useContext(RouterContext);
  const resolved = router && router.useHref && href ? router.useHref(href) : href;
  return {
    href: resolved,
    onClick: router && href ? (e) => {
      if (e && (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (target && target !== "_self"))) return;
      if (e && e.preventDefault) e.preventDefault();
      router.navigate(href, routerOptions);
    } : undefined,
  };
}
