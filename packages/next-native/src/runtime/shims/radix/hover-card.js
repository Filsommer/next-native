// @radix-ui/react-hover-card: the app's card anchored to its trigger, the Base UI PreviewCard shim's behaviour (SPEC
// §10.1: a Popover, so `native-system` gives the system sheet / popover as Base's does): touch has no hover (Radix ignores
// touch pointers), so a long-press of the trigger opens it, a pointer's hover (iPad) after `openDelay`; a tap outside
// closes it. A tap on the trigger stays the trigger's own (a link follows its href).
import { createElement } from "react";
import { useOverlay } from "../base-ui/overlay.js";
import { PreviewCardTrigger } from "../base-ui/preview-card.js";
import { RadixRoot, positionedContent, radixArrow, radixPortal, useRadixRoot } from "./overlay.js";
import { names, openState, scope, slot } from "./utils.js";

function CardRoot(props) {
  const { openDelay = 700, closeDelay = 300 } = props; // Radix's defaults
  return createElement(RadixRoot, { ctx: useRadixRoot(props, "popover", { hoverDelay: openDelay, hoverCloseDelay: closeDelay }, false) }, props.children);
}
function CardTrigger(props) {
  const ctx = useOverlay("HoverCard.Trigger");
  return createElement(PreviewCardTrigger, { delay: ctx.hoverDelay, closeDelay: ctx.hoverCloseDelay, ...slot(props),
    "data-state": openState(ctx.open), "data-popup-open": undefined });
}
const CardPortal = (props) => radixPortal(useOverlay("HoverCard.Portal"), props);
const CardContent = (props) => positionedContent(useOverlay("HoverCard.Content"), props, { prefix: "hover-card", role: "dialog", side: "bottom" });

export const { Root, Trigger, Portal, Content, Arrow, HoverCard, HoverCardTrigger, HoverCardPortal, HoverCardContent, HoverCardArrow } =
  names("HoverCard", { Root: CardRoot, Trigger: CardTrigger, Portal: CardPortal, Content: CardContent, Arrow: radixArrow });
export const createHoverCardScope = scope();
