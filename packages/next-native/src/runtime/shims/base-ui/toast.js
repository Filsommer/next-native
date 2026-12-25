// @base-ui/react/toast in the islands bundle (shadcn's Base UI `toast`, SPEC §10.0/§10.1): the app's own toast markup
// and CSS, native mechanics. The manager API (`createToastManager()`, `useToastManager()`, `<Toast.Provider
// toastManager timeout limit>`) keeps the toasts as Base UI does, and `useToastManager().toasts` is the real list, so
// the app's <ToastList> renders its <Toast.Root>/<Content>/<Title>… as on the web. <Toast.Portal> renders an
// `nn-toaster` element instead of a portal: native (Presentation/NNToast.swift) shows its viewport and cards in a
// layer above the app and its sheets, stacks them (Base UI's look in shadcn's CSS: 0.75rem peek, 10 % smaller per
// toast, 0.75rem apart when expanded, scaled from the bottom edge), slides them in and out with the cards' CSS
// transition timing, and swipes them away (Root `swipeDirection`, default down and right). Per-frame CSS variables
// (--toast-index, --toast-offset-y, --toast-swipe-movement-*…) are not set: native does that work. Timers pause while a
// finger is on a toast or the stack is expanded (a tap on a toast expands it, a tap elsewhere collapses it).
import { createContext, createElement, Fragment, useContext, useEffect, useSyncExternalStore } from "react";
import { approximate, renderPart } from "./utils.js";

const DEFAULT_TIMEOUT = 5000;
const DEFAULT_LIMIT = 3;
const STORE = Symbol("next-native.toastStore");
let nextId = 1;

/** The toasts of one manager, newest first, with their timers. */
function createStore() {
  let toasts = [];
  const listeners = new Set();
  const timers = new Map(); // id -> {remaining, started, handle}
  const store = {
    timeout: DEFAULT_TIMEOUT,
    limit: DEFAULT_LIMIT,
    expanded: false,
    paused: false,
    get toasts() { return toasts; },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    set(next) { toasts = next; listeners.forEach((l) => l()); },
    find(id) { return toasts.find((t) => t.id === id); },
    patch(id, fields) { store.set(toasts.map((t) => (t.id === id ? { ...t, ...fields } : t))); },
    startTimer(t) {
      store.stopTimer(t.id);
      const ms = t.type === "loading" ? 0 : t.timeout ?? store.timeout;
      if (!(ms > 0) || !isFinite(ms)) return;
      timers.set(t.id, { remaining: ms, started: 0, handle: 0 });
      if (!store.paused) store.resumeTimer(t.id);
    },
    resumeTimer(id) {
      const timer = timers.get(id);
      if (!timer || timer.handle) return;
      timer.started = Date.now();
      timer.handle = setTimeout(() => { timers.delete(id); store.close(id, "timeout"); }, timer.remaining);
    },
    pauseTimer(id) {
      const timer = timers.get(id);
      if (!timer || !timer.handle) return;
      clearTimeout(timer.handle);
      timer.handle = 0;
      timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.started));
    },
    stopTimer(id) {
      const timer = timers.get(id);
      if (timer && timer.handle) clearTimeout(timer.handle);
      timers.delete(id);
    },
    setPaused(paused) {
      if (store.paused === paused) return;
      store.paused = paused;
      for (const id of timers.keys()) paused ? store.pauseTimer(id) : store.resumeTimer(id);
    },
    setExpanded(expanded) {
      if (store.expanded === expanded) return;
      store.expanded = expanded;
      store.setPaused(expanded);
      store.set(toasts.slice());
    },
    /** Starts a toast's exit (native slides it out, then sends toastClosed); `swipeDirection` when swiped away. */
    close(id, reason, swipeDirection) {
      const t = store.find(id);
      if (!t || t.transitionStatus === "ending") return;
      store.stopTimer(id);
      store.patch(id, { transitionStatus: "ending", swipeDirection });
      if (t.onClose) t.onClose();
      if (toasts.filter((x) => x.transitionStatus !== "ending").length <= 1) store.setExpanded(false);
    },
    /** The exit animation ended. */
    remove(id) {
      const t = store.find(id);
      if (!t) return;
      store.set(toasts.filter((x) => x.id !== id));
      if (t.onRemove) t.onRemove();
    },
  };
  return store;
}

export function createToastManager() {
  const store = createStore();
  const manager = {
    [STORE]: store,
    add(options = {}) {
      const id = options.id || "toast-" + nextId++;
      if (options.priority === "high") approximate("toast-priority", "toast priority \"high\" is shown like any other toast");
      const existing = store.find(id);
      const t = { ...options, id, transitionStatus: undefined };
      store.set(existing ? store.toasts.map((x) => (x.id === id ? t : x)) : [t, ...store.toasts]);
      store.startTimer(t);
      return id;
    },
    close(id) {
      if (id == null) { for (const t of store.toasts) store.close(t.id, "close"); return; }
      store.close(id, "close");
    },
    update(id, updates = {}) {
      const t = store.find(id);
      if (!t) return;
      const next = { ...t, ...updates };
      store.patch(id, updates);
      if ("timeout" in updates || "type" in updates) store.startTimer(next);
    },
    promise(promise, options = {}) {
      const p = typeof promise === "function" ? promise() : promise;
      const id = manager.add({ ...asOptions(options.loading), type: "loading" });
      Promise.resolve(p).then(
        (value) => manager.update(id, { type: "success", timeout: undefined, ...asOptions(options.success, value) }),
        (error) => manager.update(id, { type: "error", timeout: undefined, ...asOptions(options.error, error) }),
      );
      return p;
    },
  };
  return manager;
}

/** A promise stage: a title string, an options object, or a function of the settled value giving either. */
function asOptions(stage, value) {
  const v = typeof stage === "function" ? stage(value) : stage;
  return v && typeof v === "object" && !("$$typeof" in v) ? v : { title: v };
}

const shared = createToastManager();
const ManagerContext = createContext(shared);
const RootContext = createContext(null);

function Provider({ children, toastManager, timeout, limit }) {
  const manager = toastManager || shared;
  const store = manager[STORE];
  useEffect(() => {
    if (timeout !== undefined) store.timeout = timeout;
    if (limit !== undefined) store.limit = limit;
  }, [store, timeout, limit]);
  return createElement(ManagerContext.Provider, { value: manager }, children);
}

function useStore() {
  const manager = useContext(ManagerContext);
  const store = manager[STORE];
  useSyncExternalStore(store.subscribe, () => store.toasts);
  return { manager, store };
}

export function useToastManager() {
  const { manager, store } = useStore();
  return { toasts: store.toasts, add: manager.add, close: manager.close, update: manager.update, promise: manager.promise };
}

/** The layer native shows above the app (instead of a portal into document.body). */
function Portal({ children }) {
  const { store } = useStore();
  // the toasts' live region (Base UI's viewport is one: role=region aria-live=polite): the cards are children of the
  // nn-toaster, not of the viewport, so it carries the region (as sonner.js's), or screen readers hear nothing
  return createElement("nn-toaster", {
    "aria-live": "polite", "aria-relevant": "additions text", "aria-atomic": "false",
    onToastSwipe: (e) => store.close(e.id, "swipe", e.direction),
    onToastClosed: (e) => store.remove(e.id),
    onToastInteract: (e) => store.setPaused(!!e.active || store.expanded),
    onToastTap: (e) => store.setExpanded(e.id != null),
  }, children);
}

/** The app's viewport element (its CSS places the stack) beside the toasts, which native lays out on their own. */
function Viewport(props) {
  const { store } = useStore();
  const { children, ...rest } = props;
  const state = { expanded: store.expanded };
  const viewport = renderPart("div", rest, state, {
    role: "region", "aria-live": "polite", "aria-label": "Notifications",
    "data-expanded": store.expanded ? "" : undefined,
    $nnToastViewport: { gap: 12, peek: 12, scale: 0.1, origin: "edge", visible: store.limit, enter: 1.5, expanded: store.expanded },
  });
  return createElement(Fragment, null, viewport, children);
}

function Root(props) {
  const { store } = useStore();
  const { toast, swipeDirection = ["down", "right"], children, ...rest } = props;
  const live = store.toasts.filter((t) => t.transitionStatus !== "ending");
  const index = Math.max(0, live.indexOf(toast));
  const ending = toast.transitionStatus === "ending";
  const state = {
    type: toast.type, expanded: store.expanded, limited: index >= store.limit, swiping: false,
    transitionStatus: toast.transitionStatus, swipeDirection: toast.swipeDirection,
  };
  const dirs = Array.isArray(swipeDirection) ? swipeDirection : [swipeDirection];
  const root = renderPart("div", rest, state, {
    role: toast.priority === "high" ? "alertdialog" : "dialog", "aria-modal": false,
    "data-type": toast.type, "data-expanded": store.expanded ? "" : undefined, "data-limited": state.limited ? "" : undefined,
    "data-ending-style": ending ? "" : undefined, "data-swipe-direction": toast.swipeDirection,
    $nnToast: { id: toast.id, swipe: dirs, ending: ending ? toast.swipeDirection || true : false },
    children,
  });
  return createElement(RootContext.Provider, { value: { toast, index, store } }, root);
}

function useRoot(part) {
  const ctx = useContext(RootContext);
  if (!ctx) throw new Error(`Base UI: <Toast.${part}> must be inside <Toast.Root>`);
  return ctx;
}

function Content(props) {
  const { index, store } = useRoot("Content");
  const behind = index > 0 && !store.expanded;
  return renderPart("div", props, { expanded: store.expanded, behind }, {
    "data-expanded": store.expanded ? "" : undefined, "data-behind": behind ? "" : undefined,
  });
}

function Title(props) {
  const { toast } = useRoot("Title");
  const children = props.children ?? toast.title;
  if (children == null || children === "") return null;
  return renderPart("h2", { ...props, children }, { type: toast.type }, {});
}

function Description(props) {
  const { toast } = useRoot("Description");
  const children = props.children ?? toast.description;
  if (children == null || children === "") return null;
  return renderPart("p", { ...props, children }, { type: toast.type }, {});
}

function Action(props) {
  const { toast } = useRoot("Action");
  const action = toast.actionProps;
  if (!action && props.children == null) return null;
  const { children: label, onClick, ...actionRest } = action || {};
  return renderPart("button", { ...actionRest, ...props, children: props.children ?? label }, { type: toast.type }, {
    type: "button", onClick: (e) => { if (onClick) onClick(e); },
  });
}

function Close(props) {
  const { toast, store } = useRoot("Close");
  return renderPart("button", props, { type: toast.type }, {
    type: "button", "aria-label": "Close", onClick: () => store.close(toast.id, "close"),
  });
}

// anchored toasts (Positioner/Arrow) are shown in the stack like the others
const Positioner = ({ children }) => createElement(Fragment, null, children);
const Arrow = () => null;

export const Toast = {
  Provider, Portal, Viewport, Root, Content, Title, Description, Close, Action, Positioner, Arrow,
  useToastManager, createToastManager,
};
export const ToastProvider = Provider, ToastPortal = Portal, ToastViewport = Viewport, ToastRoot = Root,
  ToastContent = Content, ToastTitle = Title, ToastDescription = Description, ToastClose = Close,
  ToastAction = Action, ToastPositioner = Positioner, ToastArrow = Arrow;
export { Provider, Portal };
