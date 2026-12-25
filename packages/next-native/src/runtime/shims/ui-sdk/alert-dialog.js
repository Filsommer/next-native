// @ui-sdk/react/alert-dialog: a Dialog that needs an answer (always modal, never closed by an outside press, never a
// sheet). Native presents it like a dialog an outside tap does not dismiss. `confirm()` needs an OverlayHost
// (overlays.js).
import { createController } from "./overlay.js";
import { makeDialog } from "./dialog.js";
import { named } from "./utils.js";
import { confirm } from "./overlays.js";

const d = makeDialog("alert-dialog", "alert-dialog", "AlertDialog");
export const { AlertDialog, AlertDialogTrigger, AlertDialogBackdrop, AlertDialogContent, AlertDialogTitle, AlertDialogDescription,
  AlertDialogClose, AlertDialogShortcut } = named({
  AlertDialog: d.Root, AlertDialogTrigger: d.Trigger, AlertDialogBackdrop: d.Backdrop, AlertDialogContent: d.Content,
  AlertDialogTitle: d.Title, AlertDialogDescription: d.Description, AlertDialogClose: d.Close, AlertDialogShortcut: d.Shortcut,
});
export const createAlertDialogController = createController;
export { confirm };
