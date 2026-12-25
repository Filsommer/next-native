// @base-ui/react/dialog (and the AlertDialog / Drawer / Popover shims built on the same parts): see overlay.js.
// By default native draws the app's markup and CSS as mobile web does (SPEC §10.1: the centered card over its backdrop;
// a popup with `data-side`, shadcn's Sheet, slides in from its side); `--native-presentation: system` (or the config's
// `presentation`) presents a system sheet on compact width and a centered modal on regular width.
import { createElement } from "react";
import {
  OverlayRoot, createHandle, namespace, renderBackdrop, renderClose, renderDescription, renderPopup, renderPortal, renderTitle,
  renderTrigger, renderViewport, useOverlay, useOverlayRoot,
} from "./overlay.js";

export function makeDialog(kind, name) {
  function Root(props) {
    const ctx = useOverlayRoot(props, kind);
    return createElement(OverlayRoot, { ctx }, props.children);
  }
  const Trigger = (props) => renderTrigger(useOverlay(`${name}.Trigger`, props.handle), props);
  const Portal = (props) => renderPortal(useOverlay(`${name}.Portal`), props, kind === "alert-dialog" ? { alert: true } : null);
  const Backdrop = (props) => renderBackdrop(useOverlay(`${name}.Backdrop`), props);
  const Popup = (props) => {
    const ctx = useOverlay(`${name}.Popup`);
    return renderPopup(ctx, props, { "aria-modal": ctx.modal !== false ? true : undefined, "data-nested": ctx.parent ? "" : undefined });
  };
  const Viewport = (props) => renderViewport(useOverlay(`${name}.Viewport`), props);
  const Title = (props) => renderTitle(useOverlay(`${name}.Title`), props);
  const Description = (props) => renderDescription(useOverlay(`${name}.Description`), props);
  const Close = (props) => renderClose(useOverlay(`${name}.Close`), props);
  
  return { Root, Trigger, Portal, Backdrop, Popup, Viewport, Title, Description, Close, createHandle, Handle: function Handle() { return createHandle(); } };
}

const parts = makeDialog("dialog", "Dialog");
export const { Dialog, DialogRoot, DialogTrigger, DialogPortal, DialogBackdrop, DialogPopup, DialogViewport, DialogTitle,
  DialogDescription, DialogClose } = namespace("Dialog", parts);
export const createDialogHandle = parts.createHandle;
