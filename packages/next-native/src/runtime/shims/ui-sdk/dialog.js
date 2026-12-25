// @ui-sdk/react/dialog (and alert-dialog.js): the app's content as a native modal (SPEC §10.1): by default native draws
// the app's markup and CSS as mobile web shows it (UI SDK's web.css: the centered card over its backdrop);
// `presentation="sheet"` (or "auto" on a phone) is a native sheet with the app's content, swiped away when dismissible.
import { createElement } from "react";
import {
  SdkRoot, createController, dialogContent, sdkDescription, sdkShortcut, sdkTitle, sdkTrigger, useBackdrop, useOverlay, useSdkClose,
  useSdkRoot,
} from "./overlay.js";
import { named } from "./utils.js";

/** The parts of a dialog-like component (`dialog`, `alert-dialog`). */
export function makeDialog(kind, name, Name) {
  const alert = kind === "alert-dialog";
  function Root(props) {
    const ctx = useSdkRoot(alert ? { ...props, presentation: undefined } : props, kind, { modal: true, dismissible: !alert });
    return createElement(SdkRoot, { ctx }, props.children);
  }
  const Trigger = (props) => sdkTrigger(useOverlay(`${Name}Trigger`, props.controller), `${name}-trigger`, props);
  const Backdrop = (props) => useBackdrop(useOverlay(`${Name}Backdrop`), props);
  const Content = (props) => dialogContent(useOverlay(`${Name}Content`), name, props, {
    role: alert ? "alertdialog" : "dialog",
    attrs: alert ? { alert: true } : undefined,
  });
  const Title = (props) => sdkTitle(useOverlay(`${Name}Title`), `${name}-title`, props);
  const Description = (props) => sdkDescription(useOverlay(`${Name}Description`), `${name}-description`, props);
  const Close = (props) => useSdkClose(useOverlay(`${Name}Close`), `${name}-close`, props);
  const Shortcut = (props) => sdkShortcut(`${name}-shortcut`, props);
  return { Root, Trigger, Backdrop, Content, Title, Description, Close, Shortcut };
}

const d = makeDialog("dialog", "dialog", "Dialog");
export const { Dialog, DialogTrigger, DialogBackdrop, DialogContent, DialogTitle, DialogDescription, DialogClose, DialogShortcut } = named({
  Dialog: d.Root, DialogTrigger: d.Trigger, DialogBackdrop: d.Backdrop, DialogContent: d.Content, DialogTitle: d.Title,
  DialogDescription: d.Description, DialogClose: d.Close, DialogShortcut: d.Shortcut,
});
export const createDialogController = createController;
