// Popups of the @ui-sdk/react shims (SPEC §10.1): Dialog, AlertDialog, Drawer, Popover, Tooltip, HoverCard, Menu,
// Select. The state, the nn-overlay element and its native events are the Base UI shims' (base-ui/overlay.js: native
// presents, anchors, dismisses, animates); the parts are UI SDK's:
//   <X>            the root (no element): open / defaultOpen / onOpenChange(open, details), `controller`, `modal`,
//                  `dismissible`, `presentation` ("sheet", or "auto": a sheet when the screen is at most 640 px wide
//                  and touch, decided each time it opens, as UI SDK does) → `--native-presentation: sheet`
//   <XTrigger>     toggles it; native anchors to it (`$nnTrigger`); `payload` / `controller` as UI SDK's
//   <XBackdrop>    a sibling of the content in UI SDK (the browser's top layer): drawn inside the nn-overlay
//   <XContent>     the nn-overlay (UI SDK has no Portal: content renders in place, above the page) with the popup part;
//                  an anchored one (Popover, Tooltip, HoverCard, menus) inside a positioner part with side / align /
//                  sideOffset / alignOffset; native sets --transform-origin, --anchor-width, --available-height
//   <XClose>       closes it (`value` → details.returnValue; `action`: a returned Promise keeps it open, pending)
import { Fragment, createElement, useContext, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  OverlayRoot, PositionContext, createHandle, descriptionId, nestedPositionerStyle, renderArrow, renderBackdrop, renderPortal, renderTrigger, titleId,
  transitionAttributes, useOverlay as useBaseOverlay, useOverlayRoot,
} from "../base-ui/overlay.js";
import { approximate, attachController, changeDetails, flag, isAttachable, openAttrs, part, sdkHandlers, shortcutText, withBaseUI } from "./utils.js";

/** A part's popup (its root's context, or a detached part's through `controller`: a shim's or @ui-sdk/core's). */
export const useOverlay = (name, controller, create) => useBaseOverlay(name, sdkHandle(controller, create));

// Base UI shim reasons → UI SDK's
const REASONS = { "imperative-action": "imperative", "trigger-hover": "trigger-hover" };

/**
 * `createDialogController()` & co.: opens, closes and inspects a popup from anywhere and connects triggers outside it.
 * It is the Base UI shims' handle (detached triggers find the root through it) with UI SDK's methods.
 */
export function createController() {
  const h = createHandle();
  const waiters = [];
  const root = () => h.$nnRoot;
  Object.defineProperty(h, "isOpen", { value: () => !!(root() && root().open), configurable: true, writable: true });
  h.$nnClosed = (result) => { for (const w of waiters.splice(0)) w(result); };
  h.setOpen = (open, o = {}) => {
    const r = root();
    if (!r) { if (open) h.$nnPending.setOpen(true); return !!open; }
    if (!!open === r.open) return false;
    return r.setOpen(!!open, o.reason || "imperative", o.event) !== false;
  };
  h.open = (o = {}) => {
    if (o.payload !== undefined) h.payload = o.payload;
    const done = new Promise((resolve) => waiters.push(resolve));
    h.setOpen(true, o);
    return done;
  };
  h.close = (o = {}) => {
    const r = root();
    if (!r || !r.open) return false;
    if (o.returnValue !== undefined) r.returnValue.current = o.returnValue;
    return h.setOpen(false, o);
  };
  h.toggle = (o) => (h.isOpen() ? h.close(o) : h.setOpen(true, o));
  h.getPayload = () => h.payload;
  h.focus = () => {};
  return h;
}

// @ui-sdk/core's popup controllers (createDialogController() from "@ui-sdk/core/dialog" & co.) forward their methods to
// the component attached to them: such a controller gets a shim controller attached, which its root and detached
// triggers then share (one per core controller, made by whichever of them renders first)
const ATTACHED_HANDLES = new WeakMap();
export function sdkHandle(controller, create = createController) {
  if (controller == null || (typeof controller !== "object" && typeof controller !== "function")) return undefined;
  const known = ATTACHED_HANDLES.get(controller);
  if (known) return known;
  if (typeof controller.$nnSubscribe === "function") return controller; // the shim's own
  if (!isAttachable(controller)) return undefined;
  const h = create();
  ATTACHED_HANDLES.set(controller, h);
  attachController(controller, h);
  return h;
}

const compactTouch = () => {
  try {
    if (typeof matchMedia === "function") return matchMedia("(max-width: 640px) and (pointer: coarse)").matches;
  } catch {}
  return (globalThis.innerWidth || 0) <= 640;
};

/**
 * A UI SDK popup root's state: Base UI's (open, transition status, native events) plus the controller, the
 * presentation decided when it opens, the backdrop's props (UI SDK's Backdrop is the content's sibling) and Close's
 * return value. `defaults`: { modal, dismissible }.
 */
export function useSdkRoot(props, kind, defaults = {}, extra) {
  const { controller, presentation, onOpenChange, onPayloadChange, onDismissAttempt, closeOnOutsidePress, modal = defaults.modal ?? true,
    dismissible = defaults.dismissible ?? true } = props;
  const create = defaults.create || createController;
  const own = useMemo(create, []); // eslint-disable-line react-hooks/exhaustive-deps
  const handle = sdkHandle(controller, create) || own;
  const lastPayload = useRef(undefined);
  const returnValue = useRef(undefined);
  const lastReason = useRef("none");
  const backdrop = useRef(null);
  const [, bump] = useReducer((n) => n + 1, 0);
  const presented = useRef(null);
  if (onDismissAttempt && dismissible === false) approximate("ui-sdk-dismiss-attempt", "UI SDK onDismissAttempt is not called: a popup with dismissible={false} is never dismissed natively");
  const change = (open, d) => {
    d.reason = REASONS[d.reason] || d.reason;
    if (!open) d.returnValue = returnValue.current;
    lastReason.current = d.reason;
    // the payload of this opening (a trigger's `payload`, controller.open({ payload })): onPayloadChange first, as UI SDK
    if (open && !Object.is(handle.payload, lastPayload.current)) {
      lastPayload.current = handle.payload;
      if (onPayloadChange) onPayloadChange(handle.payload, changeDetails(d.reason, d.event));
    }
    if (onOpenChange) onOpenChange(open, d);
  };
  const ctx = useOverlayRoot({ ...props, modal, onOpenChange: change, handle, dismissible: dismissible && closeOnOutsidePress !== false }, kind,
    { returnValue, backdrop, bump, ...extra });
  // the presentation of this opening (UI SDK decides "auto" each time a popup opens)
  if (!ctx.mounted) presented.current = null;
  else if (presented.current === null) presented.current = presentation === "sheet" || (presentation === "auto" && compactTouch()) ? "sheet" : "";
  ctx.presented = presented.current;
  if (kind === "drawer" || (kind === "dialog" && ctx.presented === "sheet")) ctx.swipeDismissible = dismissible;
  // a controller's open() resolves when it closes again
  const wasOpen = useRef(ctx.open);
  useLayoutEffect(() => {
    if (wasOpen.current && !ctx.open) {
      handle.$nnClosed && handle.$nnClosed({ reason: lastReason.current, returnValue: returnValue.current });
      returnValue.current = undefined;
    }
    if (!ctx.open) lastReason.current = "none"; // a subsequent controlled open has no trigger of its own
    wasOpen.current = ctx.open;
  }, [ctx.open]);
  return ctx;
}

export const SdkRoot = ({ ctx, children, state }) =>
  createElement(OverlayRoot, { ctx }, typeof children === "function" ? children(state || { open: ctx.open, payload: ctx.payload }) : children);

/** A trigger: Base UI's (toggles, anchors native's popup) with UI SDK's data-slot / data-open / data-closed. */
export function sdkTrigger(ctx, slot, props, opts) {
  const { controller, payload, shortcut, focusableWhenDisabled, children, ...rest } = props;
  if (shortcut) approximate("ui-sdk-shortcut", "UI SDK trigger shortcuts need a hardware keyboard's key events (not wired natively)");
  const state = { open: ctx.open, disabled: !!rest.disabled };
  return renderTrigger(ctx, {
    ...sdkHandlers(rest),
    children: typeof children === "function" ? children(state) : children,
    "data-slot": slot,
    ...openAttrs(ctx.open),
    "data-popup-open": undefined,
    payload,
    handle: ctx.handle,
  }, opts);
}

/** UI SDK's Backdrop: recorded on the root, drawn by the content inside its nn-overlay (UI SDK's is a sibling). */
export function useBackdrop(ctx, props) {
  ctx.backdrop.current = props;
  useLayoutEffect(() => {
    ctx.bump();
    return () => { ctx.backdrop.current = null; ctx.bump(); };
  }, []);
  return null;
}

function backdropElement(ctx, slot) {
  const props = ctx.backdrop.current;
  if (!props) return null;
  const { children, ...rest } = props;
  return renderBackdrop(ctx, { ...sdkHandlers(rest), "data-slot": slot, ...openAttrs(ctx.open), key: "b",
    children: typeof children === "function" ? children({ open: ctx.open }) : children, forceRender: true });
}

const attr = (el, name, prop) => (!el ? null : el.props && el.props[prop] != null ? el.props[prop] : typeof el.getAttribute === "function" ? el.getAttribute(name) : null);

/**
 * A `<form method="dialog">` (or a submitter's formmethod="dialog") inside a popup closes it, the submitter's value as
 * details.returnValue (reason close-press), as UI SDK's popup does with its submit listener (which runs before React's,
 * so the form's own onSubmit cannot keep it open); the nearest popup only.
 */
const formClose = (ctx) => (e) => {
  const ne = e.nativeEvent || e;
  if (ne.$nnPopupForm) return;
  const submitter = ne.submitter || null;
  const method = attr(submitter, "formmethod", "formMethod") ?? attr(e.target, "method", "method");
  if (String(method || "").toLowerCase() !== "dialog") return;
  ne.$nnPopupForm = true;
  e.preventDefault();
  const v = submitter ? attr(submitter, "value", "value") : null;
  ctx.returnValue.current = v == null || v === "" ? undefined : String(v);
  ctx.setOpen(false, "close-press", e);
};

/** A dialog's content (Dialog, AlertDialog, Drawer): the nn-overlay with the backdrop and the popup. */
export function dialogContent(ctx, name, props, { role = "dialog", own, state: extraState, attrs } = {}) {
  const { keepMounted, initialFocus, finalFocus, container, inline, ...rest } = props;
  if (inline) approximate("ui-sdk-inline", "UI SDK `inline` dialogs are presented above the page");
  const sheet = ctx.presented === "sheet";
  const state = { open: ctx.open, modal: ctx.modal, nested: !!ctx.parent, nestedOpen: false, stack: 0, payload: ctx.payload,
    pending: false, presentation: sheet ? "sheet" : "dialog", ...extraState };
  const popup = part("div", `${name}-content`, rest, state, {
    key: "p",
    $nnPart: "popup",
    $nnInitialFocus: ctx.focusFirst && !sheet && (initialFocus == null || initialFocus === "auto") ? "select" : undefined,
    role,
    tabIndex: -1,
    "aria-modal": ctx.modal !== false ? true : undefined,
    "aria-labelledby": titleId(ctx),
    "aria-describedby": descriptionId(ctx),
    ...openAttrs(ctx.open),
    ...transitionAttributes(ctx),
    "data-presentation": state.presentation,
    "data-nested": flag(ctx.parent),
    "data-native-overlay": rest["data-native-overlay"] ?? (sheet ? "sheet" : undefined),
    onSubmit: formClose(ctx),
    ...own,
  });
  return renderPortal(ctx, { keepMounted, children: createElement(Fragment, null, backdropElement(ctx, `${name}-backdrop`), popup) }, attrs);
}

const PHYSICAL = { start: "left", end: "right", "inline-start": "left", "inline-end": "right" };

/** An anchored popup's content (Popover, Tooltip, HoverCard, Menu, Select): the nn-overlay, positioner and popup. */
export function anchoredContent(ctx, name, props, { role = "dialog", side: defaultSide = "bottom", align: defaultAlign = "center", own,
  state: extraState, presentation = name, positioner, popupTag = "div" } = {}) {
  const { side: sideProp = defaultSide, align = defaultAlign, sideOffset = 0, alignOffset = 0, collisionPadding, arrowPadding,
    anchor, keepMounted, initialFocus, finalFocus, container, inline, ...rest } = props;
  const side = PHYSICAL[sideProp] || sideProp;
  const sheet = ctx.presented === "sheet";
  const state = { open: ctx.open, side, align, modal: ctx.modal, payload: ctx.payload, presentation: sheet ? "sheet" : presentation, ...extraState };
  const popup = part(popupTag, `${name}-content`, rest, state, {
    $nnPart: "popup",
    role,
    tabIndex: -1,
    ...openAttrs(ctx.open),
    ...transitionAttributes(ctx),
    "data-side": side,
    "data-align": align,
    "data-presentation": state.presentation,
    "data-native-overlay": rest["data-native-overlay"] ?? (sheet ? "sheet" : undefined),
    onSubmit: formClose(ctx),
    ...own,
  });
  const wrapper = createElement("div", {
    $nnPart: "positioner",
    style: nestedPositionerStyle(ctx.parent && !inline),
    role: "presentation",
    side, align,
    sideOffset: typeof sideOffset === "number" ? sideOffset : 0,
    alignOffset: typeof alignOffset === "number" ? alignOffset : 0,
    collisionPadding: typeof collisionPadding === "number" ? collisionPadding : undefined,
    arrowPadding: typeof arrowPadding === "number" ? arrowPadding : 5,
    ...positioner,
  }, createElement(PositionContext.Provider, { value: { side, align } }, popup));
  return renderPortal(ctx, { keepMounted: keepMounted || ctx.keepMounted, children: wrapper });
}

/** An arrow inside anchored content: Base UI's (native places it at the popup's edge facing the trigger). */
export function sdkArrow(ctx, slot, props) {
  const position = useContext(PositionContext);
  return renderArrow(ctx, { ...sdkHandlers(props), "data-slot": slot, ...openAttrs(ctx.open), "data-side": position.side, "data-align": position.align });
}

/** Close: closes the popup (reason close-press); `value` is the close's returnValue; `action` runs first. */
export function useSdkClose(ctx, slot, props) {
  const { value, action, disabled, ...rest } = props;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(undefined);
  return part("button", slot, rest, { pending, error, disabled: !!disabled }, {
    type: "button",
    disabled: disabled || undefined,
    "data-disabled": flag(disabled),
    "data-pending": flag(pending),
    "aria-busy": pending || undefined,
    "aria-disabled": pending || undefined,
    onClick: withBaseUI((e) => {
      if (e.baseUIHandlerPrevented || disabled || pending) return;
      ctx.returnValue.current = value;
      if (action) {
        setError(undefined);
        let r;
        try { r = action(e, { source: "pointer" }); } catch (err) { setError(err); return; }
        if (r && typeof r.then === "function") {
          setPending(true);
          r.then(() => { setPending(false); ctx.setOpen(false, "action", e); }, (err) => { setPending(false); setError(err); });
          return;
        }
      }
      ctx.setOpen(false, "close-press", e);
    }),
  });
}

export const sdkTitle = (ctx, slot, props) => part("h2", slot, props, {}, { id: titleId(ctx) });
export const sdkDescription = (ctx, slot, props) => part("p", slot, props, {}, { id: descriptionId(ctx) });

/** `<XShortcut>`: the trigger's shortcut as text (⌘K on Apple platforms, Ctrl+K elsewhere). */
export function sdkShortcut(slot, props) {
  const { shortcut = "", ...rest } = props;
  const text = shortcutText(shortcut);
  return part("span", slot, { ...rest, children: rest.children === undefined ? text : rest.children }, { text });
}
