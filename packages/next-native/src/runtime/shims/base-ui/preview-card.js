// @base-ui/react/preview-card (shadcn's HoverCard): the app's card anchored to its trigger, presented as a Popover
// (popover.js; SPEC §10.1). It opens on hover on the web, which a touch never gives: a long-press of the trigger opens
// it (as the tooltip shim's callout), a pointer's hover (iPad) after `delay`; a tap outside, or leaving it with the
// pointer, closes it. A tap on the trigger stays the trigger's own (a link follows its href).
import { createElement, useEffect, useRef } from "react";
import {
  OverlayRoot, createHandle, namespace, renderArrow, renderBackdrop, renderPopup, renderPortal, renderPositioner, renderViewport,
  useOverlay, useOverlayRoot,
} from "./overlay.js";
import { renderPart, withBaseUI } from "./utils.js";

const LONG_PRESS = 500; // ms, as UIKit's and Android's long-press
const OPEN_DELAY = 600, CLOSE_DELAY = 300; // Base UI's defaults

function Root(props) {
  const ctx = useOverlayRoot({ modal: false, ...props }, "popover");
  return createElement(OverlayRoot, { ctx }, props.children);
}

function Trigger(props) {
  const ctx = useOverlay("PreviewCard.Trigger", props.handle);
  const { delay = OPEN_DELAY, closeDelay = CLOSE_DELAY, handle, payload, ...rest } = props;
  const timer = useRef(0);
  const pressed = useRef(false); // the long-press opened it: the tap that ends it is not the link's
  const clear = () => { clearTimeout(timer.current); timer.current = 0; };
  useEffect(() => clear, []);
  const later = (ms, open, reason) => {
    clear();
    timer.current = setTimeout(() => { timer.current = 0; if (open && reason === "trigger-press") pressed.current = true; ctx.setOpen(open, reason); }, ms);
  };
  return renderPart("a", rest, { open: ctx.open }, {
    $nnTrigger: ctx.id,
    $nnPart: "trigger",
    "data-popup-open": ctx.open ? "" : undefined,
    onPointerDown: (e) => { if (e.pointerType !== "mouse") { pressed.current = false; later(LONG_PRESS, true, "trigger-press"); } },
    onPointerUp: (e) => { if (e.pointerType !== "mouse") clear(); },
    onPointerCancel: clear,
    onPointerEnter: (e) => { if (e.pointerType === "mouse") later(delay, true, "trigger-hover"); },
    onPointerLeave: (e) => { if (e.pointerType === "mouse") later(closeDelay, false, "trigger-hover"); else clear(); },
    onClick: withBaseUI((e) => { if (pressed.current) { pressed.current = false; e.preventDefault(); e.preventBaseUIHandler(); } }),
  });
}

const Portal = (props) => renderPortal(useOverlay("PreviewCard.Portal"), props);
const Positioner = (props) => renderPositioner(useOverlay("PreviewCard.Positioner"), props);
const Popup = (props) => renderPopup(useOverlay("PreviewCard.Popup"), props);
const Arrow = (props) => renderArrow(useOverlay("PreviewCard.Arrow"), props);
const Backdrop = (props) => renderBackdrop(useOverlay("PreviewCard.Backdrop"), props);
const Viewport = (props) => renderViewport(useOverlay("PreviewCard.Viewport"), props);

export const { PreviewCard, PreviewCardRoot, PreviewCardTrigger, PreviewCardPortal, PreviewCardPositioner, PreviewCardPopup,
  PreviewCardArrow, PreviewCardBackdrop, PreviewCardViewport } = namespace("PreviewCard", {
  Root, Trigger, Portal, Positioner, Popup, Arrow, Backdrop, Viewport, createHandle, Handle: function Handle() { return createHandle(); },
});
export const createPreviewCardHandle = createHandle;
