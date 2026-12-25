// @base-ui/react/tooltip: as on mobile web, a touch opens none (SPEC §10.1: `none` on phones; a pointer's hover shows a
// callout on iPads); `--native-presentation: system` shows a callout while the trigger is long-pressed. The popup stays
// mounted, so native shows it without asking JS first; it reports opening and closing
// (`openChange`), so `onOpenChange` and `data-popup-open` behave as on the web.
import { createElement } from "react";
import {
  OverlayRoot, createHandle, namespace, renderArrow, renderPopup, renderPortal, renderPositioner, renderTrigger, useOverlay, useOverlayRoot,
} from "./overlay.js";
import { renderPart } from "./utils.js";

function Root(props) {
  const ctx = useOverlayRoot({ modal: false, ...props, open: props.disabled ? false : props.open }, "tooltip", { keepMounted: true });
  return createElement(OverlayRoot, { ctx }, props.children);
}
// a tap stays the trigger's own (a button's onClick): the tooltip opens on long-press only
function Trigger(props) {
  const { delay, closeDelay, ...rest } = props;
  return renderTrigger({ ...useOverlay("Tooltip.Trigger", props.handle), setOpen: () => true }, rest);
}
const Portal = (props) => renderPortal(useOverlay("Tooltip.Portal"), props);
const Positioner = (props) => renderPositioner(useOverlay("Tooltip.Positioner"), props, { side: "top" });
const Popup = (props) => renderPopup(useOverlay("Tooltip.Popup"), props);
const Arrow = (props) => renderArrow(useOverlay("Tooltip.Arrow"), props);
const Provider = ({ children }) => children;
const Viewport = (props) => renderPart("div", props, {}, {});


export const { Tooltip, TooltipRoot, TooltipTrigger, TooltipPortal, TooltipPositioner, TooltipPopup, TooltipArrow,
  TooltipProvider, TooltipViewport } = namespace("Tooltip", {
  Root, Trigger, Portal, Positioner, Popup, Arrow, Provider, Viewport, createHandle, Handle: function Handle() { return createHandle(); },
});
export const createTooltipHandle = createHandle;
