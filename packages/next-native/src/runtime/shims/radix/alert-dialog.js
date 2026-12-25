// @radix-ui/react-alert-dialog: a Dialog that needs an answer (not dismissed by an outside tap or a swipe); Action and
// Cancel close it.
import { useOverlay } from "../base-ui/overlay.js";
import { dialogParts } from "./dialog.js";
import { radixClose } from "./overlay.js";
import { names, scope } from "./utils.js";

const parts = dialogParts("alert-dialog", "AlertDialog");
parts.Action = (props) => radixClose(useOverlay("AlertDialog.Action"), props);
parts.Cancel = (props) => radixClose(useOverlay("AlertDialog.Cancel"), props);

export const { Root, Trigger, Portal, Overlay, Content, Title, Description, Action, Cancel, AlertDialog, AlertDialogTrigger, AlertDialogPortal,
  AlertDialogOverlay, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel } = names("AlertDialog", parts);
export const createAlertDialogScope = scope();
