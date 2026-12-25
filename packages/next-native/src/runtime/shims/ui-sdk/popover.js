// @ui-sdk/react/popover: the app's content anchored to its trigger, placed as UI SDK places it (side / align /
// offsets, flipping at the screen's edges; SPEC §10.1). `presentation="sheet"` (or "auto" on a phone) is a native sheet.
// `openOnHover`: a pointer's hover (iPad); a touch opens it with a tap.
import { createElement } from "react";
import {
  SdkRoot, anchoredContent, createController, sdkArrow, sdkDescription, sdkShortcut, sdkTitle, sdkTrigger, useOverlay,
  useSdkClose, useSdkRoot,
} from "./overlay.js";
import { named } from "./utils.js";

function Popover(props) {
  const { openOnHover, delay, closeDelay, ...rest } = props;
  const ctx = useSdkRoot(rest, "popover", { modal: false });
  return createElement(SdkRoot, { ctx }, props.children);
}
const PopoverTrigger = (props) => sdkTrigger(useOverlay("PopoverTrigger", props.controller), "popover-trigger", props);
const PopoverContent = (props) => anchoredContent(useOverlay("PopoverContent"), "popover", props, { role: "dialog" });
const PopoverArrow = (props) => sdkArrow(useOverlay("PopoverArrow"), "popover-arrow", props);
const PopoverTitle = (props) => sdkTitle(useOverlay("PopoverTitle"), "popover-title", props);
const PopoverDescription = (props) => sdkDescription(useOverlay("PopoverDescription"), "popover-description", props);
const PopoverClose = (props) => useSdkClose(useOverlay("PopoverClose"), "popover-close", props);
const PopoverShortcut = (props) => sdkShortcut("popover-shortcut", props);

named({ Popover, PopoverTrigger, PopoverContent, PopoverArrow, PopoverTitle, PopoverDescription, PopoverClose, PopoverShortcut });
export { Popover, PopoverTrigger, PopoverContent, PopoverArrow, PopoverTitle, PopoverDescription, PopoverClose, PopoverShortcut };
export const createPopoverController = createController;
