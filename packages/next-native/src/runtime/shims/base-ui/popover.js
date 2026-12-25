// @base-ui/react/popover: the app's popup anchored to its trigger, placed as Base UI's positioner does (flips at the
// screen's edges; SPEC §10.1). `--native-presentation: system`: a sheet on compact width, UIKit's popover on regular width.
import { createElement } from "react";
import {
  OverlayRoot, createHandle, namespace, renderArrow, renderBackdrop, renderClose, renderDescription, renderPopup, renderPortal,
  renderPositioner, renderTitle, renderTrigger, renderViewport, useOverlay, useOverlayRoot,
} from "./overlay.js";
import { approximate } from "./utils.js";

function Root(props) {
  const ctx = useOverlayRoot({ modal: false, ...props }, "popover");
  return createElement(OverlayRoot, { ctx }, props.children);
}
function Trigger(props) {
  if (props.openOnHover) approximate("popover-hover", "Popover openOnHover opens on tap");
  return renderTrigger(useOverlay("Popover.Trigger", props.handle), props);
}
const Portal = (props) => renderPortal(useOverlay("Popover.Portal"), props);
const Positioner = (props) => renderPositioner(useOverlay("Popover.Positioner"), props);
const Popup = (props) => renderPopup(useOverlay("Popover.Popup"), props);
const Arrow = (props) => renderArrow(useOverlay("Popover.Arrow"), props);
const Backdrop = (props) => renderBackdrop(useOverlay("Popover.Backdrop"), props);
const Title = (props) => renderTitle(useOverlay("Popover.Title"), props);
const Description = (props) => renderDescription(useOverlay("Popover.Description"), props);
const Close = (props) => renderClose(useOverlay("Popover.Close"), props);
const Viewport = (props) => renderViewport(useOverlay("Popover.Viewport"), props);


export const { Popover, PopoverRoot, PopoverTrigger, PopoverPortal, PopoverPositioner, PopoverPopup, PopoverArrow,
  PopoverBackdrop, PopoverTitle, PopoverDescription, PopoverClose, PopoverViewport } = namespace("Popover", {
  Root, Trigger, Portal, Positioner, Popup, Arrow, Backdrop, Title, Description, Close, Viewport, createHandle, Handle: function Handle() { return createHandle(); },
});
export const createPopoverHandle = createHandle;
