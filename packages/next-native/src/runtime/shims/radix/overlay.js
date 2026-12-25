// Overlays of the Radix UI shims (SPEC §10.1): Dialog, AlertDialog, Popover, HoverCard, Tooltip, DropdownMenu,
// ContextMenu and Select's popup. The state, the nn-overlay element and its native events are the Base UI shims'
// (base-ui/overlay.js: native presents, anchors, dismisses); the parts are Radix's:
//   Portal   → the nn-overlay (Content rendered without a Portal makes its own: native presents it either way)
//   Overlay  → the backdrop part
//   Content  → the popup; a positioned one (Popover, menus, Tooltip, Select `position="popper"`) inside a wrapper that is
//              the positioner part (Radix's popper wrapper), with `side`/`align`/`sideOffset`/`alignOffset` for native and
//              Radix's CSS variables (--radix-<name>-content-transform-origin, -available-height, --radix-<name>-trigger-width…)
//              taken from the ones native sets for Base UI (--transform-origin, --available-height, --anchor-width…)
// Content's onEscapeKeyDown / onPointerDownOutside / onInteractOutside run when native dismisses the overlay (an escape
// key, an outside tap); preventDefault() keeps it open, as in Radix. onOpenChange gets `open` only.
import { createContext, createElement, useContext, useMemo, useRef } from "react";
import { OverlayRoot, descriptionId, nestedPositionerStyle, renderPortal, titleId, useOverlayRoot } from "../base-ui/overlay.js";
import { withBaseUI } from "../base-ui/utils.js";
import { flag, openState, part } from "./utils.js";

// the id of the overlay whose Portal the parts are in (a submenu's content inside its parent's Portal is not in its own)
const PortalOf = createContext(null);

/** A Radix overlay root's state: Base UI's, plus the Content's dismiss handlers. */
export function useRadixRoot(props, kind, extra, modal = true) {
  const { open, defaultOpen = false, onOpenChange } = props;
  const dismissHandlers = useRef(null);
  const ctx = useOverlayRoot({ open, defaultOpen, modal: props.modal ?? modal, onOpenChange: onOpenChange && ((next) => onOpenChange(next)) }, kind, extra);
  const base = ctx.native;
  const native = useMemo(() => ({
    ...base,
    onDismiss: (e) => {
      const h = dismissHandlers.current;
      if (h && e.reason === "escape-key" && h.onEscapeKeyDown) h.onEscapeKeyDown(e);
      if (h && e.reason === "outside-press") {
        if (h.onPointerDownOutside) h.onPointerDownOutside(e);
        if (h.onInteractOutside) h.onInteractOutside(e);
      }
      if (!e.defaultPrevented) base.onDismiss(e);
    },
  }), [base]);
  return { ...ctx, native, dismissHandlers };
}

export const RadixRoot = ({ ctx, children }) => createElement(OverlayRoot, { ctx }, children);

/** Trigger: toggles the overlay; native anchors popovers and attaches menus to it (`$nnTrigger`). */
export function radixTrigger(ctx, props, { toggles = true, popup = "dialog", tag = "button", state = openState(ctx.open) } = {}) {
  const { disabled } = props;
  return part(tag, props, {
    type: tag === "button" ? "button" : undefined,
    "aria-haspopup": popup || undefined,
    "aria-expanded": popup ? ctx.open : undefined,
    "data-state": state,
    "data-disabled": flag(disabled),
    disabled: disabled || undefined,
    $nnTrigger: ctx.id,
    $nnPart: "trigger",
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      ctx.setOpen(toggles ? !ctx.open : true, "trigger-press", e);
    }),
  });
}

export function radixPortal(ctx, props) {
  const { forceMount, container, children } = props;
  return renderPortal(ctx, { keepMounted: forceMount, children: createElement(PortalOf.Provider, { value: ctx.id }, children) });
}

/** A Content outside its Portal: in an nn-overlay of its own. */
function inPortal(ctx, el, forceMount) {
  return useContext(PortalOf) === ctx.id ? el : renderPortal(ctx, { keepMounted: forceMount, children: el });
}

function takeDismissHandlers(ctx, props) {
  const { onEscapeKeyDown, onPointerDownOutside, onInteractOutside, onFocusOutside, onOpenAutoFocus, onCloseAutoFocus, ...rest } = props;
  ctx.dismissHandlers.current = { onEscapeKeyDown, onPointerDownOutside, onInteractOutside };
  return rest;
}

/** Overlay: the backdrop part in its Portal (the nn-overlay's lifetime is its own). Outside the Portal (vaul's snap points
 * example puts it under the Root) it is a box in the page: Radix's Presence renders it only while open and modal, or
 * never (`outside: false`: a native sheet draws its own scrim), else a `fixed inset-0` box covers the closed page. */
export function radixOverlay(ctx, props, { outside = true } = {}) {
  const { forceMount, ...rest } = props;
  if (useContext(PortalOf) !== ctx.id && !(outside && ctx.modal && (ctx.open || forceMount))) return null;
  return part("div", rest, { $nnPart: "backdrop", "data-state": openState(ctx.open), style: { pointerEvents: "auto" } });
}

/** A dialog's Content (Dialog, AlertDialog, Sheet). */
export function dialogContent(ctx, props, role = "dialog") {
  const { forceMount, ...rest } = takeDismissHandlers(ctx, props);
  // named and described by its Title and Description, as Radix's Content (aria-labelledby / aria-describedby)
  return inPortal(ctx, part("div", rest, { $nnPart: "popup", role, tabIndex: -1, "data-state": openState(ctx.open),
    $nnInitialFocus: ctx.focusFirst && props.onOpenAutoFocus == null ? "select" : undefined,
    "aria-labelledby": titleId(ctx), "aria-describedby": descriptionId(ctx) }), forceMount);
}

/** An anchored Content: the positioner wrapper and the popup. `state` overrides data-state (Tooltip's delayed-open). */
export function positionedContent(ctx, props, { prefix, role, side: defaultSide = "bottom", align: defaultAlign = "center", own }) {
  const { forceMount, side = defaultSide, align = defaultAlign, sideOffset = 0, alignOffset = 0, avoidCollisions, collisionBoundary,
    collisionPadding, arrowPadding, sticky, hideWhenDetached, updatePositionStrategy, loop, style, ...rest } = takeDismissHandlers(ctx, props);
  const vars = {
    [`--radix-${prefix}-content-transform-origin`]: "var(--transform-origin)",
    [`--radix-${prefix}-content-available-width`]: "var(--available-width)",
    [`--radix-${prefix}-content-available-height`]: "var(--available-height)",
    [`--radix-${prefix}-trigger-width`]: "var(--anchor-width)",
    [`--radix-${prefix}-trigger-height`]: "var(--anchor-height)",
    // Radix's Popper sets these on its wrapper too (its size() middleware); apps read them directly: shadcn-v4's mobile
    // nav is `w-(--radix-popper-available-width) h-(--radix-popper-available-height)` (corpus-depth)
    "--radix-popper-transform-origin": "var(--transform-origin)",
    "--radix-popper-available-width": "var(--available-width)",
    "--radix-popper-available-height": "var(--available-height)",
    "--radix-popper-anchor-width": "var(--anchor-width)",
    "--radix-popper-anchor-height": "var(--anchor-height)",
  };
  const popup = part("div", { ...rest, style: style ? { ...vars, ...style } : vars }, {
    $nnPart: "popup", role, tabIndex: -1, "data-state": openState(ctx.open), "data-side": side, "data-align": align, ...own,
  });
  const positioner = createElement("div", {
    style: nestedPositionerStyle(ctx.parent),
    $nnPart: "positioner", "data-radix-popper-content-wrapper": "", side, align,
    sideOffset: typeof sideOffset === "number" ? sideOffset : 0, alignOffset: typeof alignOffset === "number" ? alignOffset : 0,
    // Radix's Popper default collision padding is 0 (Base UI's, native's default, 5; Select's 10: select.js): shadcn-v4's mobile nav sits at the
    // viewport's edge, its list 5 pt to the right with 5 (ipad-corpus-images); a per-side object is taken as 0
    collisionPadding: typeof collisionPadding === "number" ? collisionPadding : 0,
    arrowPadding: typeof arrowPadding === "number" ? arrowPadding : 0, // (Radix's default; Base UI's is 5)
  }, popup);
  return inPortal(ctx, positioner, forceMount);
}

/** Arrow: Radix's svg triangle (or the asChild element) in its PopperArrow's absolute <span>, which native places at the
 * popup's edge facing the trigger and rotates to point there (NNOverlays: Floating UI's arrow middleware); the app's
 * classes stay on the svg (shadcn's `rotate-45` square turns about its own centre inside the turned span). */
export function radixArrow(props) {
  const { width = 10, height = 5, ...rest } = props;
  const svg = part("svg", { width, height, viewBox: "0 0 30 10", preserveAspectRatio: "none", children: props.asChild ? undefined : createElement("polygon", { points: "0,0 30,0 15,10" }), ...rest },
    { style: { display: "block" } });
  return createElement("span", { $nnPart: "arrow", "aria-hidden": true, style: { position: "absolute" } }, svg);
}

export function radixClose(ctx, props) {
  return part("button", props, {
    type: "button",
    onClick: withBaseUI((e) => { if (!e.baseUIHandlerPrevented) ctx.setOpen(false, "close-press", e); }),
  });
}

// a dialog's (ctx given) carry the ids its Content points at (dialogContent)
export const radixTitle = (props, ctx) => part("h2", props, ctx ? { id: titleId(ctx) } : {});
export const radixDescription = (props, ctx) => part("p", props, ctx ? { id: descriptionId(ctx) } : {});
