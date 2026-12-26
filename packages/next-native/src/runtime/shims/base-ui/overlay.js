// Overlays of the @base-ui/react shims (SPEC §10.1): Dialog, AlertDialog, Drawer, Popover, Tooltip, Menu, ContextMenu,
// Select. React keeps Base UI's state model (open, controlled/uncontrolled, change details); native presents.
//
// The Portal renders an `nn-overlay` host element in place of Base UI's portal into <body>:
//   <nn-overlay kind="dialog" open for="o3" modal dismissible onDismiss onClosed onOpened onOpenChange>…parts…</nn-overlay>
// It is never laid out in the page: native decides the presentation from the popup's `--native-presentation` (sheet,
// popover, modal, callout, inline, none) and lays the parts out in a presented container (Presentation/,
// NNOverlays). Parts carry `$nnPart` ("backdrop" | "positioner" | "popup" | "viewport" | "arrow") so native can drop
// what a native presentation replaces (backdrops, positioning, the popup's own surface on a sheet's glass). The
// trigger carries `$nnTrigger` = the overlay's `for`: native anchors popovers to it and attaches long-presses.
// Native → JS events on the nn-overlay:
//   dismiss {reason}   the user dismissed it natively (swipe, outside tap, escape); preventDefault() keeps it open
//   closed / opened    the native dismissal / presentation finished (unmount; onOpenChangeComplete); presented inline
//                      or as a modal, when the popup's CSS enter/exit animations have ended (Base UI waits for
//                      `getAnimations()` the same way)
//   openChange {open, reason}  natively opened or closed (context menu or tooltip long-press)
// Base UI's transition status: the backdrop, popup and viewport get `data-starting-style` for the first frame after
// mounting (CSS transitions start from those values) and `data-ending-style` while closing (useTransitionStatus).
import { createContext, createElement, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { changeDetails, renderPart, useControlled, useEvent, useOverlayId, withBaseUI } from "./utils.js";

// A portal inside a modal must clear the modal's stacking context. Use the UI SDK
// fallback level on the positioner, since raising the popup inside it is too late.
export const nestedPositionerStyle = (parent) => parent ? { zIndex: 2147483000 } : undefined;

// UI SDK focuses the listbox. Base UI, Radix and React Aria focus the selected option.
export function usePopupFocus(active) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (active) ref.current?.focus?.({ preventScroll: true });
  }, [active]);
  return ref;
}

export const OverlayContext = createContext(null);
// Keep the hook order when a trigger gains or loses its handle. A fresh reader would
// make React schedule a store check after every render of every attached part.
const NO_HANDLE = { $nnSubscribe: () => () => {}, getSnapshot: () => null };
/** A part's overlay: its Root's (context), or for a detached trigger (`<X.Trigger handle>` outside the Root) the Root
 *  that renders with the same handle, once it has rendered (until then a trigger that opens it when it does). */
export const useOverlay = (part, handle) => {
  const ctx = useContext(OverlayContext);
  const h = handle && typeof handle.$nnSubscribe === "function" ? handle : NO_HANDLE;
  const detached = useSyncExternalStore(h.$nnSubscribe, h === NO_HANDLE ? h.getSnapshot : () => h.$nnRoot);
  if (ctx) return ctx;
  if (detached) return detached;
  if (h !== NO_HANDLE) return h.$nnPending;
  throw new Error(`Base UI: <${part}> must be used within its Root`);
};

/**
 * `X.createHandle()`: connects detached triggers to their Root (Base UI's DialogHandle & co.): `open(triggerId?)`,
 * `close()`, `isOpen`; a trigger's `payload` is what the Root's function children get (`{({ payload }) => …}`).
 */
export function createHandle() {
  const listeners = new Set();
  let wantsOpen = false;
  const handle = {
    $nnRoot: null,
    $nnSubscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    $nnPublish(ctx) { if (handle.$nnRoot !== ctx) { handle.$nnRoot = ctx; listeners.forEach((l) => l()); } },
    $nnWantsOpen() { const w = wantsOpen; wantsOpen = false; return w; },
    // before its Root has rendered: a closed overlay whose trigger opens it once the Root is there
    $nnPending: { kind: "dialog", open: false, id: undefined, setOpen(open) { wantsOpen = !!open; }, transitionStatus: undefined },
    payload: undefined,
    open() { if (handle.$nnRoot) handle.$nnRoot.setOpen(true, "imperative-action"); else wantsOpen = true; },
    close() { if (handle.$nnRoot) handle.$nnRoot.setOpen(false, "imperative-action"); },
    get isOpen() { return !!(handle.$nnRoot && handle.$nnRoot.open); },
  };
  return handle;
}

/**
 * The state of an overlay Root. `kind`: dialog | alert-dialog | drawer | popover | tooltip | menu | context-menu |
 * select. `keepMounted`: render the parts while closed.
 */
export function useOverlayRoot(props, kind, extra) {
  const { open: openProp, defaultOpen = false, onOpenChange, onOpenChangeComplete, modal = true, actionsRef } = props;
  const [open, setOpenState] = useControlled(openProp, defaultOpen, onOpenChange);
  const [mounted, setMounted] = useState(open);
  // Base UI's useTransitionStatus: `starting` when mounting (not for a popup open on its first render), `ending` while
  // closing, cleared one animation frame after opening
  const [transitionStatus, setTransitionStatus] = useState(undefined);
  if (open && !mounted) { setMounted(true); setTransitionStatus("starting"); }
  if (!open && mounted && transitionStatus !== "ending") setTransitionStatus("ending");
  if (!open && !mounted && transitionStatus === "ending") setTransitionStatus(undefined);
  // A controlled dialog opened from a menu has no interaction on its own trigger.
  // Keep the popup focus default for a direct tap and an initially open dialog.
  const triggerOpen = useRef(open);
  useLayoutEffect(() => {
    if (!open) { triggerOpen.current = false; return undefined; }
    const frame = requestAnimationFrame(() => setTransitionStatus(undefined));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const id = useOverlayId();
  const parent = useContext(OverlayContext);
  const setOpen = useEvent((next, reason, event) => {
    if (next === open) return true;
    if (!setOpenState(next, changeDetails(reason, event))) return false;
    if (next) triggerOpen.current = reason === "trigger-press";
    return true;
  });
  const complete = useEvent((isOpen) => onOpenChangeComplete && onOpenChangeComplete(isOpen));
  const titleId = useRef(null);
  if (actionsRef) actionsRef.current = { close: () => setOpen(false, "imperative-action"), unmount: () => setMounted(false) };
  const native = useMemo(() => ({
    onDismiss: withBaseUI((e) => { if (!setOpen(false, e.reason || "outside-press", e)) e.preventDefault(); }),
    onClosed: () => { setMounted(false); complete(false); },
    onOpened: () => complete(true),
    onOpenChange: withBaseUI((e) => { setOpen(!!e.open, e.reason || (e.open ? "trigger-press" : "none"), e); }),
  }), [setOpen, complete]);
  const handle = props.handle && typeof props.handle.$nnPublish === "function" ? props.handle : null;
  // (a new object each render, on purpose: callers attach per-render members to it, ui-sdk's `ctx.select` /
  // `ctx.presented`, which their parts and detached triggers read: js-runtime-perf.test.ts 2d)
  const ctx = {
    kind, id, open, mounted: mounted || open, setOpen, modal, native, parent, titleId, transitionStatus, handle,
    focusFirst: kind === "dialog" && open && !triggerOpen.current,
    payload: handle ? handle.payload : undefined,
    dismissible: kind !== "alert-dialog" && !props.disablePointerDismissal && props.dismissible !== false,
    ...extra,
  };
  // detached triggers read this Root through its handle; one pressed before it rendered opens it now
  useLayoutEffect(() => {
    if (!handle) return undefined;
    handle.$nnPublish(ctx);
    if (handle.$nnWantsOpen() && !open) setOpen(true, "trigger-press");
    return undefined;
  });
  useLayoutEffect(() => (handle ? () => handle.$nnPublish(null) : undefined), [handle]);
  return ctx;
}

/** `data-starting-style` / `data-ending-style` of a part (Base UI's transitionStatusMapping). */
export const transitionAttributes = (ctx) => ({
  "data-starting-style": ctx.transitionStatus === "starting" ? "" : undefined,
  "data-ending-style": ctx.transitionStatus === "ending" ? "" : undefined,
});

/** The Root: provides the overlay context; renders no element (Base UI roots render none). */
export function OverlayRoot({ ctx, children }) {
  // a Root's function children get the payload of the detached trigger that opened it
  return createElement(OverlayContext.Provider, { value: ctx }, typeof children === "function" ? children({ payload: ctx.payload }) : children);
}

/** A trigger: a button that toggles the overlay (`toggles: false` only opens) and that native anchors to. */
export function renderTrigger(ctx, props, { toggles = true, part = "trigger", extraState } = {}) {
  const { nativeButton, handle, payload, disabled, openOnHover, delay, closeDelay, ...rest } = props;
  const state = { open: ctx.open, disabled: !!disabled, ...extraState };
  return renderPart("button", rest, state, {
    type: nativeButton === false ? undefined : "button",
    disabled: disabled || undefined,
    "data-popup-open": ctx.open ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    "aria-expanded": ctx.open,
    "aria-haspopup": ctx.kind === "menu" || ctx.kind === "select" ? "menu" : "dialog",
    // a menu's trigger names its popup (Base UI's); a detached trigger (`handle`) has none: one menu, many triggers
    id: ctx.kind === "menu" && !handle ? triggerId(ctx) : undefined,
    $nnTrigger: ctx.id,
    $nnPart: part,
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      if (handle && typeof handle.$nnPublish === "function") handle.payload = payload;
      ctx.setOpen(toggles ? !ctx.open : true, "trigger-press", e);
    }),
  });
}

/**
 * The Portal: the `nn-overlay` element, while mounted (open, or closing natively) or with `keepMounted`. `attrs` adds
 * what native needs to present it (`alert`, `snapPoints`, …).
 */
export function renderPortal(ctx, props, attrs) {
  const { children, keepMounted, container, className, render, style, ...rest } = props;
  if (!ctx.mounted && !keepMounted && !ctx.keepMounted) return null;
  return createElement("nn-overlay", {
    ...attrs,
    "data-slot": rest["data-slot"],
    kind: ctx.kind,
    open: ctx.open,
    for: ctx.id,
    modal: ctx.modal !== false,
    dismissible: ctx.dismissible,
    swipeDismissible: ctx.swipeDismissible,
    nested: ctx.parent ? ctx.parent.id : undefined,
    ...ctx.native,
  }, children);
}

const openState = (ctx) => ({ open: ctx.open, closed: !ctx.open });

/** Dialog, AlertDialog and Drawer share one root context in Base UI: any of them inside another is nested. */
const DIALOG_KINDS = new Set(["dialog", "alert-dialog", "drawer"]);
const isNested = (ctx) => !!ctx.parent && (ctx.parent.kind === ctx.kind || (DIALOG_KINDS.has(ctx.kind) && DIALOG_KINDS.has(ctx.parent.kind)));

/** Backdrop: drawn only by presentations that keep the page visible as on the web (a centered modal). */
export function renderBackdrop(ctx, props) {
  const { forceRender, ...rest } = props;
  if (isNested(ctx) && !forceRender) return null; // nested: the outer one dims, as Base UI renders no nested backdrop
  return renderPart("div", rest, { open: ctx.open, transitionStatus: ctx.transitionStatus }, {
    $nnPart: "backdrop",
    role: "presentation",
    "data-open": ctx.open ? "" : undefined,
    "data-closed": ctx.open ? undefined : "",
    ...transitionAttributes(ctx),
  });
}

/** Positioner: side/align/offsets for anchored presentations (native reads them; on the web Floating UI does this). */
export function renderPositioner(ctx, props, defaults = {}) {
  const { side = defaults.side ?? "bottom", align = defaults.align ?? "center", sideOffset = 0, alignOffset = 0,
    collisionPadding, collisionBoundary, collisionAvoidance, sticky, positionMethod, arrowPadding, anchor, trackAnchor,
    disableAnchorTracking, alignItemWithTrigger, ...rest } = props;
  const state = { open: ctx.open, side, align, anchorHidden: false };
  const el = renderPart("div", rest, state, {
    $nnPart: "positioner",
    role: "presentation",
    side, align,
    sideOffset: typeof sideOffset === "number" ? sideOffset : 0,
    alignOffset: typeof alignOffset === "number" ? alignOffset : 0,
    arrowPadding: typeof arrowPadding === "number" ? arrowPadding : 5, // (Base UI's default)
    "data-side": side,
    "data-align": align,
    "data-open": ctx.open ? "" : undefined,
    "data-closed": ctx.open ? undefined : "",
  });
  return createElement(PositionContext.Provider, { value: { side, align } }, el);
}

// only parts inside a Positioner have a side (a dialog's popup has none; native reads `data-side` as shadcn's Sheet)
export const PositionContext = createContext({ side: undefined, align: undefined });

/** The Popup: the content root native lays out in the presented container. */
export function renderPopup(ctx, props, own, extraState) {
  const { initialFocus, finalFocus, ...rest } = props;
  const position = useContext(PositionContext);
  const state = { ...openState(ctx), side: position.side, align: position.align, transitionStatus: ctx.transitionStatus, ...extraState };
  const role = ctx.kind === "alert-dialog" ? "alertdialog" : ctx.kind === "tooltip" ? "tooltip" : "dialog";
  return renderPart("div", rest, state, {
    $nnPart: "popup",
    $nnInitialFocus: ctx.focusFirst && initialFocus === undefined ? "first" : undefined,
    role,
    // named and described by its Title and Description, as Base UI's popups (a screen reader says "Cart, dialog")
    ...(role === "tooltip" ? {} : { "aria-labelledby": titleId(ctx), "aria-describedby": descriptionId(ctx) }),
    tabIndex: -1, // focusable by script, as Base UI's popups: a touch-opened dialog focuses it (DOM/NNFocus)
    "data-open": ctx.open ? "" : undefined,
    "data-closed": ctx.open ? undefined : "",
    "data-side": position.side,
    "data-align": position.align,
    ...transitionAttributes(ctx),
    ...own,
  });
}

export function renderArrow(ctx, props) {
  const position = useContext(PositionContext);
  return renderPart("div", props, { open: ctx.open, side: position.side, align: position.align }, {
    $nnPart: "arrow", "aria-hidden": true, "data-side": position.side, "data-align": position.align,
    style: { position: "absolute" }, // Floating UI's arrow styles; native sets its offset (NNOverlays)
  });
}

/** Close button: closes the overlay (`reason` close-press). */
export function renderClose(ctx, props) {
  const { nativeButton, disabled, ...rest } = props;
  return renderPart("button", rest, { disabled: !!disabled }, {
    type: "button",
    disabled: disabled || undefined,
    onClick: withBaseUI((e) => { if (!e.baseUIHandlerPrevented) ctx.setOpen(false, "close-press", e); }),
  });
}

// (their ids name and describe the popup: renderPopup; an app's own id wins and then names nothing, a rare case)
export const titleId = (ctx) => ctx.id + "-title";
export const triggerId = (ctx) => ctx.id + "-trigger";
export const descriptionId = (ctx) => ctx.id + "-description";
export const renderTitle = (ctx, props) => renderPart("h2", props, {}, { id: titleId(ctx) });
export const renderDescription = (ctx, props) => renderPart("p", props, {}, { id: descriptionId(ctx) });

/** A Viewport part (Dialog/Drawer/Popover): a wrapper native lays out like the popup's container. */
export const renderViewport = (ctx, props) =>
  renderPart("div", props, { ...openState(ctx), transitionStatus: ctx.transitionStatus }, { $nnPart: "viewport", ...transitionAttributes(ctx) });

/**
 * Builds a Base UI namespace and its flat part names: `parts("Dialog", {Root, Trigger})` → `{Dialog: {Root, Trigger},
 * DialogRoot, DialogTrigger}` (deep client references from server components ask for the flat names).
 */
export function namespace(name, parts) {
  const out = { [name]: parts };
  for (const k in parts) {
    if (typeof parts[k] === "function" && !parts[k].displayName) parts[k].displayName = `${name}.${k}`;
    out[name + k] = parts[k];
  }
  return out;
}
