// @ui-sdk/react/tooltip: as UI SDK on a touch screen, a tap on a plain tooltip's trigger only presses it (SPEC §10.1,
// the Base UI tooltip shim: `none` on phones, a pointer's hover shows it on iPads); a `toggleable` one opens and closes
// on a tap. `--native-presentation: system` shows a callout while the trigger is long-pressed. The content stays
// mounted, so native shows it without asking JS first.
import { createElement } from "react";
import { TooltipTrigger as BaseTrigger } from "../base-ui/tooltip.js";
import { SdkRoot, anchoredContent, createController, sdkArrow, sdkHandle, sdkShortcut, sdkTrigger, useOverlay, useSdkRoot } from "./overlay.js";
import { named, sdkHandlers } from "./utils.js";

function Tooltip(props) {
  const { delay, closeDelay, toggleable, closeOnPress, type, shortcut, disabled, ...rest } = props;
  const ctx = useSdkRoot({ ...rest, open: disabled ? false : rest.open }, "tooltip", { modal: false }, { keepMounted: true, toggleable: !!toggleable });
  return createElement(SdkRoot, { ctx }, props.children);
}
function TooltipTrigger(props) {
  const ctx = useOverlay("TooltipTrigger", props.controller);
  const { controller, payload, children, ...rest } = props;
  // `toggleable` (an info button whose only job is the tip): a tap opens and closes it, on touch screens too
  if (ctx.toggleable) return sdkTrigger(ctx, "tooltip-trigger", props);
  // a detached trigger (outside <Tooltip controller>) finds its root through the controller, with its payload
  return createElement(BaseTrigger, { ...sdkHandlers(rest), "data-slot": "tooltip-trigger", "data-popup-open": undefined,
    handle: sdkHandle(controller), payload, children: typeof children === "function" ? children({ open: ctx.open }) : children });
}
function TooltipContent(props) {
  const ctx = useOverlay("TooltipContent");
  // a toggleable tip is shown on phones too: the app's markup anchored to its trigger (`inline`; native shows no plain
  // tooltip on touch, and `popover` would be UIKit's bubble on iOS)
  return anchoredContent(ctx, "tooltip", props, {
    role: "tooltip", side: "top", state: { instant: false },
    own: { tabIndex: undefined, "data-native-overlay": props["data-native-overlay"] ?? (ctx.toggleable ? "inline" : undefined) },
  });
}
const TooltipArrow = (props) => sdkArrow(useOverlay("TooltipArrow"), "tooltip-arrow", props);
const TooltipShortcut = (props) => sdkShortcut("tooltip-shortcut", props);

named({ Tooltip, TooltipTrigger, TooltipContent, TooltipArrow, TooltipShortcut });
export { Tooltip, TooltipTrigger, TooltipContent, TooltipArrow, TooltipShortcut };
export const createTooltipController = createController;
