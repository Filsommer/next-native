// react-aria-components' overlays without React Aria's portal, focus scope and positioning (SPEC §10.1): the native
// `nn-overlay` presents them, as for the Base UI and Radix shims (base-ui/overlay.js explains the element and its
// native events). The parts are React Aria's:
//   DialogTrigger      the open state (OverlayTriggerStateContext) and the press responder its trigger (the first
//                      Button / Pressable inside) takes: `$nnTrigger` ties it to the overlay, a press toggles it
//   ModalOverlay       the nn-overlay + the "viewport" part (React Aria's full-screen overlay <div>, the dim), Modal
//                      inside it the "popup" part; a Modal alone makes its own ModalOverlay (React Aria's too)
//   Popover            the nn-overlay + a positioner (`placement` → side/align, `offset` / `crossOffset`) + the popup
//                      (React Aria's Popover <div>, `data-placement`, `data-trigger`, `--trigger-width` from native's
//                      `--anchor-width`)
//   Dialog             the <section role="dialog"> with its slots: Heading slot="title", Button slot="close"
//   Tooltip            a long-press callout with `--native-presentation: system`, none otherwise (a touch shows no
//                      tooltip in Chrome either: React Aria ignores touch hovers)
// `data-entering` stays until native reports the presentation ended (`opened`), `data-exiting` until it reports the
// exit ended (`closed`), so tw-animate-css's `data-entering:animate-in` / `data-exiting:animate-out` run as on the web.
import { createContext, createElement, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { nestedPositionerStyle } from "../base-ui/overlay.js";
import { useMenuTriggerState } from "react-stately/useMenuTriggerState";
import {
  ClearPressResponder, DEFAULT_SLOT, PressResponder, Provider, domProps, element, mergeProps, on, useContextProps, useId,
  useOverlayTriggerState, useRenderProps,
} from "./utils.js";
import { ButtonContext, HeadingContext, TextContext } from "./controls.js";

export const OverlayTriggerStateContext = createContext(null);
export const DialogContext = createContext({});
export const PopoverContext = createContext(null);
export const ModalContext = createContext(null);
export const TooltipTriggerStateContext = createContext(null);
export const TooltipContext = createContext(null);
export const OverlayArrowContext = createContext({ placement: "bottom" });
// the open nn-overlay a part is in (nested overlays name their parent: native closes them together)
export const OverlayIdContext = createContext(null);

let nextId = 1;
export function useOverlayId() {
  const ref = useRef(null);
  if (ref.current === null) ref.current = "ra" + nextId++;
  return ref.current;
}

/**
 * The native side of an open state: mounted while open or exiting natively, `entering` until native reports the
 * presentation ended, the nn-overlay's event handlers.
 */
export function useNativeOverlay(state, { keepMounted = false, dismissible = true, onDismiss } = {}) {
  const isOpen = !!(state && state.isOpen);
  const [mounted, setMounted] = useState(isOpen);
  const [entering, setEntering] = useState(isOpen);
  const wasOpen = useRef(isOpen);
  if (isOpen && !mounted) { setMounted(true); setEntering(true); }
  if (isOpen && !wasOpen.current) { wasOpen.current = true; if (!entering) setEntering(true); }
  if (!isOpen && wasOpen.current) wasOpen.current = false;
  const latest = useRef(state);
  latest.current = state;
  const latestDismiss = useRef(onDismiss);
  latestDismiss.current = onDismiss;
  const native = useMemo(() => ({
    onDismiss: (e) => {
      if (latestDismiss.current && latestDismiss.current(e) === false) { e.preventDefault(); return; }
      if (latest.current) latest.current.close ? latest.current.close() : latest.current.setOpen(false);
    },
    onClosed: () => setMounted(false),
    onOpened: () => setEntering(false),
    onOpenChange: (e) => { const s = latest.current; if (s) s.setOpen(!!e.open); },
  }), []);
  return {
    isOpen, mounted: mounted || isOpen || keepMounted, native, dismissible,
    isEntering: isOpen && entering, isExiting: !isOpen && mounted,
  };
}

/** The nn-overlay element of an open state. */
function nnOverlay(id, kind, o, { modal = true, alert, parent, slot }, children) {
  if (!o.mounted) return null;
  return createElement("nn-overlay", {
    kind, open: o.isOpen, for: id, modal, dismissible: o.dismissible, nested: parent || undefined, alert: alert || undefined,
    "data-slot": slot, ...o.native,
  }, createElement(OverlayIdContext.Provider, { value: id }, createElement(ClearPressResponder, null, children)));
}

// ---- DialogTrigger ----

export function DialogTrigger(props) {
  const state = useMenuTriggerState(props); // (React Aria's: submenus inside a popover dialog)
  const id = useOverlayId();
  const triggerId = useId();
  return createElement(Provider, { values: [
    [OverlayTriggerStateContext, state],
    [RootMenuTriggerStateContext, state],
    [DialogContext, { "aria-labelledby": triggerId }],
    [PopoverContext, { trigger: "DialogTrigger", overlayId: id }],
    [ModalContext, { overlayId: id }],
  ] }, createElement(PressResponder, {
    id: triggerId,
    onPress: () => state.toggle(),
    isPressed: state.isOpen,
    "aria-expanded": state.isOpen,
    $nnTrigger: id,
  }, props.children));
}
// (menus.js provides it too; declared here so DialogTrigger can hand its state to a nested Menu)
export const RootMenuTriggerStateContext = createContext(null);

// ---- Modal, ModalOverlay ----

const InternalModalContext = createContext(null);

function useModalState(props) {
  const ctx = useContext(OverlayTriggerStateContext);
  const local = useOverlayTriggerState(props);
  return props.isOpen != null || props.defaultOpen != null || !ctx ? local : ctx;
}

export function ModalOverlay(props) {
  [props] = useContextProps(props, null, ModalContext);
  const state = useModalState(props);
  const own = useOverlayId();
  const id = props.overlayId || own;
  const parent = useContext(OverlayIdContext);
  const { isDismissable = false, isKeyboardDismissDisabled = false, shouldCloseOnInteractOutside } = props;
  const o = useNativeOverlay(state, { dismissible: isDismissable, onDismiss: (e) => {
    if (e.reason === "escape-key" && isKeyboardDismissDisabled) return false;
    if (e.reason === "outside-press" && shouldCloseOnInteractOutside && !shouldCloseOnInteractOutside(e.target)) return false;
    return true;
  } });
  const values = { isEntering: o.isEntering || !!props.isEntering, isExiting: o.isExiting || !!props.isExiting, state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-ModalOverlay" });
  const style = { ...renderProps.style, "--visual-viewport-width": "100dvw", "--visual-viewport-height": "100dvh", "--page-width": "100vw", "--page-height": "100vh" };
  const alert = !isDismissable && isKeyboardDismissDisabled;
  const overlay = element("div", {
    ...mergeProps(domProps(props, { events: false }), renderProps),
    style,
    $nnPart: "viewport",
    "data-entering": on(values.isEntering),
    "data-exiting": on(values.isExiting),
  }, props.render, values, createElement(InternalModalContext.Provider, { value: { state, values, isDismissable } },
    // its state for the Dialog inside (`slot="close"`, `close()`), as React Aria's ModalOverlay provides it: a
    // controlled one (isOpen + onOpenChange, no DialogTrigger) has no other
    createElement(OverlayTriggerStateContext.Provider, { value: state }, renderProps.children)));
  return nnOverlay(id, "dialog", o, { modal: true, alert, parent, slot: props["data-slot"] }, overlay);
}

export function Modal(props) {
  const inner = useContext(InternalModalContext);
  if (!inner) {
    // React Aria: a Modal outside a ModalOverlay renders its own (unstyled) overlay
    const { isDismissable, isKeyboardDismissDisabled, isOpen, defaultOpen, onOpenChange, isEntering, isExiting, shouldCloseOnInteractOutside, ...rest } = props;
    return createElement(ModalOverlay, { isDismissable, isKeyboardDismissDisabled, isOpen, defaultOpen, onOpenChange, isEntering, isExiting,
      shouldCloseOnInteractOutside, className: undefined }, createElement(Modal, rest));
  }
  const values = { isEntering: inner.values.isEntering, isExiting: inner.values.isExiting, state: inner.state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Modal" });
  return element("div", {
    ...mergeProps(domProps(props, { events: false }), renderProps),
    $nnPart: "popup",
    "data-entering": on(values.isEntering),
    "data-exiting": on(values.isExiting),
  }, props.render, values);
}

// ---- Dialog ----

export function Dialog(props) {
  const ctxLabel = useContext(DialogContext);
  const original = props["aria-labelledby"];
  [props] = useContextProps(props, null, DialogContext);
  const state = useContext(OverlayTriggerStateContext);
  const titleId = useId();
  const close = () => { if (state) state.close(); };
  const renderProps = useRenderProps({ defaultClassName: "react-aria-Dialog", className: props.className, style: props.style, children: props.children, values: { close } });
  const labelledby = original || (props["aria-label"] ? undefined : titleId);
  return element("section", {
    ...mergeProps(domProps(props), renderProps),
    role: props.role || "dialog",
    tabIndex: -1,
    "aria-labelledby": labelledby,
    slot: props.slot || undefined,
    // (React Aria labels it by the trigger when there is no title slot: ctxLabel)
    "data-labelled-by-trigger": undefined,
  }, props.render, null, createElement(Provider, { values: [
    [HeadingContext, { slots: { [DEFAULT_SLOT]: {}, title: { id: titleId, level: 2 } } }],
    [TextContext, { slots: { [DEFAULT_SLOT]: {}, description: {} } }],
    [ButtonContext, { slots: { [DEFAULT_SLOT]: {}, close: { onPress: close } } }],
  ] }, renderProps.children));
}

// ---- Popover ----

/** React Aria's placement ("bottom start", "end top", "left") → native's side / align (LTR: start = left). */
export function placementOf(placement = "bottom") {
  const [a, b] = String(placement).split(" ");
  const side = a === "start" ? "left" : a === "end" ? "right" : a;
  const align = !b ? "center" : b === "top" || b === "left" || b === "start" ? "start" : b === "bottom" || b === "right" || b === "end" ? "end" : "center";
  return { side, align };
}

const KINDS = { DialogTrigger: "popover", MenuTrigger: "menu", SubmenuTrigger: "menu", Select: "select", ComboBox: "popover", PreviewTrigger: "popover" };

export function Popover(props) {
  [props] = useContextProps(props, null, PopoverContext);
  const ctxState = useContext(OverlayTriggerStateContext);
  const local = useOverlayTriggerState(props);
  const state = props.isOpen != null || props.defaultOpen != null || !ctxState ? local : ctxState;
  const own = useOverlayId();
  const id = props.overlayId || own;
  const parent = useContext(OverlayIdContext);
  const trigger = props.trigger || null;
  // a MenuTrigger trigger="contextMenu": Base UI's context-menu protocol (native opens it on a long-press of the
  // trigger, at the finger), non-modal as Base UI's ContextMenu
  const kind = props.contextMenu ? "context-menu" : KINDS[trigger] || "popover";
  const isNonModal = !!props.isNonModal || trigger === "ComboBox" || kind === "context-menu";
  // menus and selects stay mounted, a combobox's list so its items are known while closed
  const o = useNativeOverlay(state, { keepMounted: kind === "menu" || kind === "context-menu" || kind === "select" || trigger === "ComboBox", dismissible: true, onDismiss: (e) => {
    if (e.reason === "escape-key" && props.isKeyboardDismissDisabled) return false;
    if (e.reason === "outside-press" && props.shouldCloseOnInteractOutside && !props.shouldCloseOnInteractOutside(e.target)) return false;
    return true;
  } });
  const { side, align } = placementOf(props.placement || (trigger === "SubmenuTrigger" ? "end top" : "bottom"));
  const offset = props.offset ?? (trigger === "SubmenuTrigger" ? -2 : 8);
  const values = { trigger, placement: side, isEntering: o.isEntering || !!props.isEntering, isExiting: o.isExiting || !!props.isExiting };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Popover" });
  const style = { "--trigger-width": "var(--anchor-width)", "--trigger-anchor-point": "var(--transform-origin)", ...renderProps.style };
  const popup = element("div", {
    ...mergeProps(domProps(props, { events: false }), renderProps),
    style,
    $nnPart: "popup",
    role: trigger === "DialogTrigger" ? "dialog" : undefined,
    tabIndex: trigger === "DialogTrigger" ? -1 : undefined,
    "data-trigger": trigger || undefined,
    "data-placement": side,
    "data-entering": on(values.isEntering),
    "data-exiting": on(values.isExiting),
  }, props.render, values, createElement(OverlayArrowContext.Provider, { value: { placement: side } },
    trigger === "DialogTrigger" ? createElement(DialogContext.Provider, { value: { "aria-labelledby": undefined } }, renderProps.children) : renderProps.children));
  const positioner = createElement("div", {
    $nnPart: "positioner", side, align, style: nestedPositionerStyle(parent),
    sideOffset: typeof offset === "number" ? offset : 8,
    alignOffset: typeof props.crossOffset === "number" ? props.crossOffset : 0,
    collisionPadding: typeof props.containerPadding === "number" ? props.containerPadding : 12,
    arrowPadding: 0,
  }, popup);
  return nnOverlay(id, kind, o, { modal: !isNonModal, parent, slot: props["data-slot"] }, positioner);
}

export function OverlayArrow(props) {
  const { placement } = useContext(OverlayArrowContext);
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-OverlayArrow", values: { placement } });
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    style: { position: "absolute", ...renderProps.style },
    $nnPart: "arrow",
    "aria-hidden": true,
    "data-placement": placement,
  }, props.render, null);
}

// ---- Tooltip ----

export function TooltipTrigger(props) {
  const state = useOverlayTriggerState({ ...props, isOpen: props.isDisabled ? false : props.isOpen });
  const id = useOverlayId();
  const tooltipId = useId();
  return createElement(Provider, { values: [
    [TooltipTriggerStateContext, state],
    [TooltipContext, { overlayId: id, tooltipId }],
  ] }, createElement(PressResponder, { $nnTrigger: id, "aria-describedby": state.isOpen ? tooltipId : undefined }, props.children));
}

export function Tooltip(props) {
  [props] = useContextProps(props, null, TooltipContext);
  const ctxState = useContext(TooltipTriggerStateContext);
  const local = useOverlayTriggerState(props);
  const state = props.isOpen != null || props.defaultOpen != null || !ctxState ? local : ctxState;
  const own = useOverlayId();
  const id = props.overlayId || own;
  const o = useNativeOverlay(state, { keepMounted: true });
  const { side, align } = placementOf(props.placement || "top");
  const values = { placement: side, isEntering: o.isEntering, isExiting: o.isExiting, state };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Tooltip" });
  const popup = element("div", {
    ...mergeProps(domProps(props), renderProps),
    id: props.tooltipId,
    role: "tooltip",
    $nnPart: "popup",
    "data-placement": side,
    "data-entering": on(values.isEntering),
    "data-exiting": on(values.isExiting),
  }, props.render, values, createElement(OverlayArrowContext.Provider, { value: { placement: side } }, renderProps.children));
  const positioner = createElement("div", { $nnPart: "positioner", side, align, sideOffset: props.offset ?? 0, alignOffset: props.crossOffset ?? 0, arrowPadding: 0 }, popup);
  return nnOverlay(id, "tooltip", o, { modal: false }, positioner);
}

/** PreviewTrigger (a hover card): like a tooltip on a touch screen (a long-press callout with `system`). */
export function PreviewTrigger(props) {
  const state = useOverlayTriggerState(props);
  const id = useOverlayId();
  const triggerId = useId();
  return createElement(Provider, { values: [
    [OverlayTriggerStateContext, state],
    [PopoverContext, { trigger: "PreviewTrigger", overlayId: id, isNonModal: true }],
  ] }, createElement(PressResponder, { id: triggerId, "aria-haspopup": "dialog", "aria-expanded": state.isOpen, $nnTrigger: id }, props.children));
}
