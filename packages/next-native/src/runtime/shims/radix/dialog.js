// @radix-ui/react-dialog (and AlertDialog, shadcn's Sheet): presented natively as the Base UI Dialog shim's (SPEC §10.1:
// the app's centered card over its backdrop, a Content with `data-side`, shadcn's Sheet, from its side; `system`: a sheet
// on compact width, a centered modal on regular width). Parts: overlay.js.
import { useOverlay } from "../base-ui/overlay.js";
import { RadixRoot, dialogContent, radixClose, radixDescription, radixOverlay, radixPortal, radixTitle, radixTrigger, useRadixRoot } from "./overlay.js";
import { names, scope } from "./utils.js";
import { createElement } from "react";

export function dialogParts(kind, name) {
  function Root(props) {
    return createElement(RadixRoot, { ctx: useRadixRoot(props, kind) }, props.children);
  }
  return {
    Root,
    Trigger: (props) => radixTrigger(useOverlay(`${name}.Trigger`), props),
    Portal: (props) => radixPortal(useOverlay(`${name}.Portal`), props),
    Overlay: (props) => radixOverlay(useOverlay(`${name}.Overlay`), props),
    Content: (props) => dialogContent(useOverlay(`${name}.Content`), props, kind === "alert-dialog" ? "alertdialog" : "dialog"),
    Title: (props) => radixTitle(props, useOverlay(`${name}.Title`)),
    Description: (props) => radixDescription(props, useOverlay(`${name}.Description`)),
    Close: (props) => radixClose(useOverlay(`${name}.Close`), props),
  };
}

export const { Root, Trigger, Portal, Overlay, Content, Title, Description, Close, Dialog, DialogTrigger, DialogPortal, DialogOverlay,
  DialogContent, DialogTitle, DialogDescription, DialogClose } = names("Dialog", dialogParts("dialog", "Dialog"));
export const createDialogScope = scope();
export const WarningProvider = ({ children }) => children;
