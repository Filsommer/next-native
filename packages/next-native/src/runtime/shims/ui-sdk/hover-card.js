// @ui-sdk/react/hover-card: the app's card anchored to its trigger (the Base UI PreviewCard shim's behaviour, SPEC
// §10.1): hover means nothing on a phone, so a long-press of the trigger opens it, a pointer's hover (iPad) after
// `delay`; a tap outside closes it. A tap on the trigger stays the trigger's own (a link follows its href).
import { createElement } from "react";
import { PreviewCardTrigger } from "../base-ui/preview-card.js";
import { SdkRoot, anchoredContent, createController, sdkArrow, useOverlay, useSdkRoot } from "./overlay.js";
import { named, openAttrs, sdkHandlers } from "./utils.js";

function HoverCard(props) {
  const { delay, closeDelay, disabled, ...rest } = props;
  const ctx = useSdkRoot({ ...rest, open: disabled ? false : rest.open }, "popover", { modal: false }, { hoverDelay: delay, hoverCloseDelay: closeDelay });
  return createElement(SdkRoot, { ctx }, props.children);
}
function HoverCardTrigger(props) {
  const ctx = useOverlay("HoverCardTrigger", props.controller);
  const { controller, payload, children, ...rest } = props;
  return createElement(PreviewCardTrigger, { delay: ctx.hoverDelay, closeDelay: ctx.hoverCloseDelay, ...sdkHandlers(rest),
    "data-slot": "hover-card-trigger", ...openAttrs(ctx.open), "data-popup-open": undefined,
    children: typeof children === "function" ? children({ open: ctx.open }) : children });
}
const HoverCardContent = (props) => anchoredContent(useOverlay("HoverCardContent"), "hover-card", props, { role: "dialog" });
const HoverCardArrow = (props) => sdkArrow(useOverlay("HoverCardArrow"), "hover-card-arrow", props);

named({ HoverCard, HoverCardTrigger, HoverCardContent, HoverCardArrow });
export { HoverCard, HoverCardTrigger, HoverCardContent, HoverCardArrow };
export const createHoverCardController = createController;
