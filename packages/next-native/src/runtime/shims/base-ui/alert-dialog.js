// @base-ui/react/alert-dialog: a Dialog that needs an answer. Native presents it like a dialog that an outside tap does
// not dismiss (as a system sheet: one that cannot be swiped away, isModalInPresentation).
import { makeDialog } from "./dialog.js";
import { namespace } from "./overlay.js";

export const { AlertDialog, AlertDialogRoot, AlertDialogTrigger, AlertDialogPortal, AlertDialogBackdrop, AlertDialogPopup,
  AlertDialogViewport, AlertDialogTitle, AlertDialogDescription, AlertDialogClose } = namespace("AlertDialog", makeDialog("alert-dialog", "AlertDialog"));
