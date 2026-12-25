// @radix-ui/react-popover: the Base UI Popover shim's presentation (the app's card anchored to the trigger; `system`: a
// sheet on compact width, UIKit's popover on regular width). Anchor is a plain element: native anchors to the Trigger.
import { createElement } from "react";
import { useOverlay } from "../base-ui/overlay.js";
import { RadixRoot, positionedContent, radixArrow, radixClose, radixDescription, radixPortal, radixTitle, radixTrigger, useRadixRoot } from "./overlay.js";
import { names, part, scope } from "./utils.js";

function Root(props) {
  return createElement(RadixRoot, { ctx: useRadixRoot(props, "popover", undefined, false) }, props.children);
}

export const { Trigger, Anchor, Portal, Content, Close, Arrow, Title, Description, Popover, PopoverTrigger, PopoverAnchor,
  PopoverPortal, PopoverContent, PopoverClose, PopoverArrow, PopoverTitle, PopoverDescription } = names("Popover", {
  Root,
  Trigger: (props) => radixTrigger(useOverlay("Popover.Trigger"), props),
  Anchor: (props) => part("div", props, {}),
  Portal: (props) => radixPortal(useOverlay("Popover.Portal"), props),
  Content: (props) => positionedContent(useOverlay("Popover.Content"), props, { prefix: "popover", role: "dialog" }),
  Close: (props) => radixClose(useOverlay("Popover.Close"), props),
  Arrow: radixArrow,
  Title: radixTitle,
  Description: radixDescription,
});
export { Root };
export const createPopoverScope = scope();
