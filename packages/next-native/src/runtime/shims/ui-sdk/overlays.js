// @ui-sdk/react/overlays: OverlayHost shows what `toast()` and `confirm()` open from anywhere: the shared toaster's
// region (unless the app placed a ToastRegion for it) and each question as an alert dialog (alert-dialog.js, a native
// modal), resolving `true` when its "confirm" Close is pressed.
import { createElement, useState, useSyncExternalStore } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "./alert-dialog.js";
import { toast as sharedToaster, ToastRegion } from "./toast.js";
import { named } from "./utils.js";

let questions = [];
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
let nextId = 1;

/** Asks a question in an alert dialog (an OverlayHost must be mounted); resolves true when it is agreed to. */
export function confirm(options = {}) {
  return new Promise((resolve) => {
    questions = [...questions, { id: nextId++, options, resolve }];
    emit();
  });
}

function Question({ q }) {
  const [open, setOpen] = useState(true);
  const o = q.options;
  return createElement(AlertDialog, {
    open,
    onOpenChange: (next, d) => { if (!next) { setOpen(false); q.resolve(d.returnValue === "confirm"); } },
    onOpenChangeComplete: (isOpen) => { if (!isOpen) { questions = questions.filter((x) => x !== q); emit(); } },
  }, createElement(AlertDialogContent, null,
    createElement(AlertDialogTitle, null, o.title),
    o.description ? createElement(AlertDialogDescription, null, o.description) : null,
    createElement("div", null,
      createElement(AlertDialogClose, null, o.cancelLabel ?? "Cancel"),
      createElement(AlertDialogClose, { value: "confirm" }, o.confirmLabel ?? "Continue"))));
}

function OverlayHost(props) {
  const { toast: regionProps } = props;
  const list = useSyncExternalStore(subscribe, () => questions);
  const regions = sharedToaster.$nnRegions;
  const placed = useSyncExternalStore((l) => { regions.listeners.add(l); return () => regions.listeners.delete(l); }, () => regions.placed > 0);
  return [
    placed ? null : createElement(ToastRegion, { key: "toasts", ...regionProps, toaster: sharedToaster, $nnHost: true }),
    ...list.map((q) => createElement(Question, { key: q.id, q })),
  ];
}

named({ OverlayHost });
export { OverlayHost };
