// @ui-sdk/react/toast: UI SDK's toaster API (`toast(message, options)`, `.success/.info/.warning/.error/.loading`,
// `.promise`, `.update`, `.dismiss`, `createToaster()`) over the Base UI toast shim's manager and native mechanics
// (SPEC §10.1, base-ui/toast.js): the app's own ToastRegion / Toast markup and CSS, shown by native in a layer above the
// app and its sheets, stacked, slid in and out with the cards' CSS timing, swiped away; timers pause while a finger
// is on a toast or the stack is expanded. Toasts carry UI SDK's data-slot (`toast-region`, `toast-list`, `toast`,
// `toast-title`…) and `data-type` / `data-front` / `data-expanded`.
import { createContext, createElement, isValidElement, useContext, useLayoutEffect, useState } from "react";
import {
  ToastPortal, ToastProvider, ToastRoot, ToastViewport, createToastManager, useToastManager,
} from "../base-ui/toast.js";
import { flag, named, part, withBaseUI } from "./utils.js";

const ToastContext = createContext(null);
const useToast = (name) => {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error(`UI SDK: ${name} must be used inside <Toast>, in a <ToastRegion>.`);
  return ctx;
};

/** UI SDK toast options → a Base UI manager toast (the options ride along as `sdk`). */
const toItem = (o) => ({ id: o.id, title: o.title, description: o.description, type: o.type, timeout: o.duration, sdk: o,
  onClose: o.onDismiss ? () => o.onDismiss({ reason: "dismiss", cancel() {} }) : undefined });
const isOptions = (a) => a && typeof a === "object" && !isValidElement(a);

/** A queue of toasts: a function that adds one, with UI SDK's methods. */
export function createToaster() {
  const manager = createToastManager();
  const regions = { placed: 0, listeners: new Set(), set(n) { regions.placed = n; regions.listeners.forEach((l) => l()); } };
  const add = (a, b, type) => {
    const o = isOptions(a) ? { ...a } : { ...b, title: a };
    if (type) o.type = type;
    return manager.add(toItem(o));
  };
  const toast = (a, b) => add(a, b);
  for (const type of ["success", "info", "warning", "error", "loading"]) toast[type] = (a, b) => add(a, b, type);
  toast.dismiss = (id) => manager.close(id);
  toast.update = (id, o = {}) => { manager.update(id, toItem({ ...o, id })); return true; };
  toast.promise = (promise, stages = {}) => {
    const stage = (s, v) => { const x = typeof s === "function" ? s(v) : s; return isOptions(x) ? x : { title: x }; };
    const id = add(stage(stages.loading), undefined, "loading");
    Promise.resolve(typeof promise === "function" ? promise() : promise).then(
      (v) => manager.update(id, toItem({ type: "success", ...stage(stages.success, v), id })),
      (e) => manager.update(id, toItem({ type: "error", ...stage(stages.error, e), id })));
    return id;
  };
  toast.$nnManager = manager;
  toast.$nnRegions = regions;
  return toast;
}

/** The shared toaster, which OverlayHost shows. */
export const toast = createToaster();

/** The default toast markup (UI SDK's, when the region has no children). */
const DataToast = ({ item }) => createElement(Toast, null,
  createElement("div", null, item.title != null ? createElement(ToastTitle) : null, item.description != null ? createElement(ToastDescription) : null),
  item.sdk.action ? createElement(ToastAction) : null,
  item.sdk.cancel ? createElement(ToastClose, { action: item.sdk.cancel.onCancel }, item.sdk.cancel.label) : null);

// UI SDK's stack is its <ol> (web.css's toast-list): every toast shown in full, 8 px apart (its gap), newest at the edge,
// the list as wide as its widest toast (shrink-to-fit at the region's start). Native applies it (`list`) only while the
// cards are in that flow: an app whose CSS positions its cards itself (shadcn's `absolute` cards on UI SDK: a collapsed
// pile, as on the web) keeps Base UI's pile config
const LIST = { gap: 8, expanded: true, fit: true };

function Toasts({ toaster, children, side, align, maxVisible, expanded, ...rest }) {
  const { toasts } = useToastManager();
  const state = { side, align, expanded: !!expanded, toasts };
  const list = toasts.map((item, index) => createElement(ToastContext.Provider, { key: item.id, value: { item, index, toaster, expanded: !!expanded } },
    children ? children(item.sdk, { toast: item.sdk, index }) : createElement(DataToast, { item })));
  return createElement(ToastPortal, null,
    createElement(ToastViewport, { "data-slot": "toast-region", "data-side": side, "data-align": align, "data-expanded": flag(expanded),
      render: (p) => part("section", null, { ...rest, ...p, $nnToastViewport: { ...p.$nnToastViewport, list: LIST, edge: side === "top" ? "top" : "bottom" } }, state, {}) }),
    list); // the cards are the nn-toaster's own children (native stacks them); UI SDK's <ol> list has no box of its own here
}

/** Where a toaster's toasts show: native's layer above the app (the region element keeps the app's CSS). */
function ToastRegion(props) {
  const { toaster = toast, side = "bottom", align = "end", maxVisible = 3, $nnHost, ...rest } = props;
  // the app's regions count (OverlayHost then shows none of its own); OverlayHost's own region (`$nnHost`) does not,
  // or placing it would unmount it again
  useLayoutEffect(() => {
    const r = toaster.$nnRegions;
    if (!r || $nnHost) return undefined;
    r.set(r.placed + 1);
    return () => r.set(r.placed - 1);
  }, [toaster, $nnHost]);
  return createElement(ToastProvider, { toastManager: toaster.$nnManager, limit: maxVisible },
    createElement(Toasts, { toaster, side, align, maxVisible, ...rest }));
}

function Toast(props) {
  const { item, index, expanded } = useToast("Toast");
  const leaving = item.transitionStatus === "ending";
  const state = { type: item.type, index, front: index === 0, expanded, leaving, pending: false, error: undefined };
  return createElement(ToastRoot, { toast: item, render: (p) => part("li", "toast", { ...props, ...p }, state, {
    style: { listStyleType: "none" },
    "data-type": item.type, "data-front": flag(index === 0), "data-expanded": flag(expanded),
  }) });
}

const textPart = (name, slot, key) => function Part(props) {
  const { item } = useToast(name);
  const children = props.children ?? item[key];
  return children == null ? null : part("div", slot, { ...props, children }, { type: item.type }, {});
};
const ToastTitle = textPart("ToastTitle", "toast-title", "title");
const ToastDescription = textPart("ToastDescription", "toast-description", "description");

/** A button that runs the toast's `action` (or `onAction`); a returned Promise keeps it pending, then dismisses. */
function useActionButton(slot, run, dismissAfter, props, fallback) {
  const { item, toaster } = useToast(slot);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(undefined);
  const { children, ...rest } = props;
  return part(item.sdk.action && item.sdk.action.href && slot === "toast-action" ? "a" : "button", slot,
    { ...rest, children: children ?? fallback }, { pending, error }, {
      type: "button",
      href: slot === "toast-action" && item.sdk.action ? item.sdk.action.href : undefined,
      "data-pending": flag(pending), "aria-busy": pending || undefined,
      onClick: withBaseUI((e) => {
        if (e.baseUIHandlerPrevented || pending) return;
        let r;
        try { r = run ? run(e, { source: "pointer" }) : undefined; } catch (err) { setError(err); return; }
        if (r && typeof r.then === "function") {
          setPending(true);
          r.then(() => { setPending(false); toaster.dismiss(item.id); }, (err) => { setPending(false); setError(err); });
        } else if (dismissAfter) toaster.dismiss(item.id);
      }),
    });
}
function ToastAction(props) {
  const { item } = useToast("ToastAction");
  const { onAction, dismiss, ...rest } = props;
  const action = item.sdk.action;
  if (!action && !onAction) return null;
  return useActionButton("toast-action", onAction || (action && action.onAction), dismiss ?? (action ? action.dismiss !== false : true), rest, action && action.label);
}
function ToastClose(props) {
  const { action, ...rest } = props;
  return useActionButton("toast-close", action, true, { "aria-label": props.children ? undefined : "Close", ...rest });
}

named({ ToastRegion, Toast, ToastTitle, ToastDescription, ToastAction, ToastClose });
export { ToastRegion, Toast, ToastTitle, ToastDescription, ToastAction, ToastClose };
