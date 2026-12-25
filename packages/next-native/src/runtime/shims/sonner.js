// `sonner` in the islands bundle (shadcn's Toaster, SPEC §10.0/§10.1): the same toast() API and <Toaster> props,
// sonner's look and native mechanics. <Toaster> renders sonner's markup (li[data-sonner-toast] with [data-icon],
// [data-content] > [data-title] + [data-description], [data-button] action/cancel, [data-close-button]) with sonner's
// stylesheet as inline styles (sonner injects its CSS at runtime on the web, so it is not in the app's CSS), themed
// by the Toaster's `theme`, `richColors` and CSS variables (`--normal-bg: var(--popover)` reads the app's :root
// variables), plus the app's `toastOptions.classNames` / `className` / `style`. All of it sits in an `nn-toaster`
// element: native (Presentation/NNToast.swift) shows it above the app and its sheets, stacks it as sonner does
// (collapsed: 14px peek and 5 % smaller per toast, three visible; expanded on tap: all of them 14px apart), slides
// toasts in and out (400 ms ease) and swipes them away toward the edge they sit at. Timers pause while a finger is on
// a toast or the stack is expanded. Without a mounted <Toaster>, toast() shows nothing, as on the web.
import { cloneElement, createElement, isValidElement, useEffect, useState, useSyncExternalStore } from "react";

const VISIBLE_TOASTS = 3, VIEWPORT_OFFSET = 24, MOBILE_VIEWPORT_OFFSET = 16, TOAST_LIFETIME = 4000, TOAST_WIDTH = 356, GAP = 14;
const dev = process.env.NODE_ENV !== "production";
const warned = new Set();
const approximate = (key, message) => {
  if (dev && !warned.has(key)) { warned.add(key); console.warn(`next-native: ${message} (sonner shim, SPEC §10.1)`); }
};

// ---- the store (sonner's ToastState) ---------------------------------------------------------------------------

let toasts = []; // newest first
let expanded = false;
let interacting = false;
let nextId = 1;
const listeners = new Set();
const timers = new Map(); // id -> {remaining, started, handle}
let defaults = { duration: TOAST_LIFETIME };
const emit = () => { toasts = toasts.slice(); listeners.forEach((l) => l()); };
const find = (id) => toasts.find((t) => t.id === id);

const paused = () => expanded || interacting;
function startTimer(t) {
  stopTimer(t.id);
  const ms = t.duration ?? defaults.duration ?? TOAST_LIFETIME;
  if (t.type === "loading" || t.promise || !(ms > 0) || !isFinite(ms)) return;
  timers.set(t.id, { remaining: ms, started: 0, handle: 0 });
  if (!paused()) resumeTimer(t.id);
}
function resumeTimer(id) {
  const timer = timers.get(id);
  if (!timer || timer.handle) return;
  timer.started = Date.now();
  timer.handle = setTimeout(() => {
    timers.delete(id);
    const t = find(id);
    if (t && t.onAutoClose) t.onAutoClose(t);
    remove(id);
  }, timer.remaining);
}
function pauseTimer(id) {
  const timer = timers.get(id);
  if (!timer || !timer.handle) return;
  clearTimeout(timer.handle);
  timer.handle = 0;
  timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.started));
}
function stopTimer(id) {
  const timer = timers.get(id);
  if (timer && timer.handle) clearTimeout(timer.handle);
  timers.delete(id);
}
function updatePause() { for (const id of timers.keys()) paused() ? pauseTimer(id) : resumeTimer(id); }

// A toast shown again under its id while its card leaves, as web sonner 2.0.8 has it: its dismissal reaches the
// <Toaster> two frames later (ToastState's rAF, then the Toaster's rAF sets `delete`) and the card unmounts 200 ms after
// that (TIME_BEFORE_UNMOUNT). Shown again before the first frame, it is the toast on screen, updated; after it and
// before the unmount, it merges into the leaving card (`delete` survives the merge) and is lost; after the unmount it is
// a new toast. Chrome 158: 0 ms shown, 50-200 ms lost, from 250 ms shown (dom-restyle-after-move-skeptic data/chrome-toast).
const UNMOUNT = 200;
const exits = new Map(); // id -> {lostUntil} of a leaving toast
const frame = (fn) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(fn) : setTimeout(fn, 16));

/** Starts a toast's exit: native slides it out (or it was swiped), then toastClosed drops it. */
function remove(id, swipeDirection) {
  const t = find(id);
  if (!t || t.removed) return;
  stopTimer(id);
  const exit = { lostUntil: 0 };
  exits.set(id, exit);
  frame(() => { exit.lostUntil = Infinity; frame(() => { exit.lostUntil = Date.now() + UNMOUNT; }); });
  toasts = toasts.map((x) => (x.id === id ? { ...x, removed: true, swipeDirection } : x));
  if (toasts.filter((x) => !x.removed).length <= 1) expanded = false;
  emit();
}
function dismiss(id) {
  const t = find(id);
  if (!t || t.removed) return;
  if (t.onDismiss) t.onDismiss(t);
  remove(id);
}

function show(type, message, options = {}) {
  const id = options.id ?? nextId++;
  const existing = find(id);
  if (existing && existing.removed && Date.now() < (exits.get(id)?.lostUntil ?? 0)) return id; // lost, as on the web (above)
  exits.delete(id);
  const t = { ...(existing && !existing.removed ? existing : {}), ...options, id, type, title: message, removed: false };
  if (options.position) approximate("toast-position", "a toast's own `position` is shown at the Toaster's position");
  toasts = existing ? toasts.map((x) => (x.id === id ? t : x)) : [t, ...toasts];
  startTimer(t);
  emit();
  return id;
}

export function toast(message, options) { return show("default", message, options); }
toast.message = (message, options) => show("default", message, options);
toast.success = (message, options) => show("success", message, options);
toast.error = (message, options) => show("error", message, options);
toast.info = (message, options) => show("info", message, options);
toast.warning = (message, options) => show("warning", message, options);
toast.loading = (message, options) => show("loading", message, options);
toast.custom = (render, options = {}) => {
  const id = options.id ?? nextId++;
  return show("default", undefined, { ...options, id, jsx: typeof render === "function" ? render(id) : render });
};
toast.dismiss = (id) => {
  if (id == null) { for (const t of toasts) dismiss(t.id); return; }
  dismiss(id);
};
toast.promise = (promise, data = {}) => {
  const p = typeof promise === "function" ? promise() : promise;
  const id = data.loading !== undefined ? show("loading", data.loading, { ...data, promise: true }) : undefined;
  const settle = (type, value, arg) => {
    const content = typeof value === "function" ? value(arg) : value;
    if (content === undefined) { if (id !== undefined) dismiss(id); return; }
    const msg = content && typeof content === "object" && !isValidElement(content) && "message" in content ? content : { message: content };
    show(type, msg.message, { ...data, ...msg, id, promise: false });
  };
  Promise.resolve(p).then((v) => settle("success", data.success, v), (e) => settle("error", data.error, e))
    .finally(() => data.finally && data.finally());
  return { unwrap: () => p, id };
};
toast.getHistory = () => toasts.slice();
toast.getToasts = () => toasts.filter((t) => !t.removed);

const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
const getSnapshot = () => toasts;
export function useSonner() {
  return { toasts: useSyncExternalStore(subscribe, getSnapshot, getSnapshot).filter((t) => !t.removed) };
}

// ---- sonner's look (dist/styles.css) ------------------------------------------------------------------------------

// (sonner's hsl() colors as hex: [background, border, text] for rich colors)
const THEMES = {
  light: {
    bg: "#ffffff", border: "#ededed", text: "#171717", description: "#3f3f3f", cancel: "rgba(0, 0, 0, 0.08)",
    success: ["#ecfdf3", "#bffcd9", "#008a2e"], info: ["#f0f8ff", "#dde7fd", "#0973dc"],
    warning: ["#fffcf0", "#fbeeb1", "#dc7609"], error: ["#fff0f0", "#ffe0e1", "#e60000"],
  },
  dark: {
    bg: "#000000", border: "#333333", text: "#fcfcfc", description: "#e8e8e8", cancel: "rgba(255, 255, 255, 0.3)",
    success: ["#001f0f", "#003d1c", "#59f3a6"], info: ["#000d1f", "#19233e", "#5896f3"],
    warning: ["#1d1f00", "#2e2e00", "#f3cf58"], error: ["#2d0607", "#4d0408", "#ff9ea1"],
  },
};
const FONT = "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif";
const FADE = { transitionProperty: "opacity", transitionDuration: "400ms", transitionTimingFunction: "ease" };
// sonner's stylesheet: @media (prefers-reduced-motion) { [data-sonner-toast], [data-sonner-toast] > * { transition: none
// !important; animation: none !important } }: toasts appear, stack and leave without moving (native reads the card's
// transition, so 0 ms means no animation there too)
const STILL = { transitionProperty: "none", transitionDuration: "0ms" };

const svg = (viewBox, d) => createElement("svg", { xmlns: "http://www.w3.org/2000/svg", viewBox, fill: "currentColor", height: "20", width: "20", "aria-hidden": "true" },
  createElement("path", { fillRule: "evenodd", clipRule: "evenodd", d }));
const ICONS = {
  success: svg("0 0 20 20", "M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z"),
  warning: svg("0 0 24 24", "M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.752-2.5-2.598-4.5L9.4 3.003zM12 8.25a.75.75 0 01.75.75v3.75a.75.75 0 01-1.5 0V9a.75.75 0 01.75-.75zm0 8.25a.75.75 0 100-1.5.75.75 0 000 1.5z"),
  info: svg("0 0 20 20", "M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"),
  error: svg("0 0 20 20", "M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z"),
};
const CLOSE = createElement("svg", { xmlns: "http://www.w3.org/2000/svg", width: "12", height: "12", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" },
  createElement("line", { x1: "18", y1: "6", x2: "6", y2: "18" }), createElement("line", { x1: "6", y1: "6", x2: "18", y2: "18" }));
/** sonner's 12-bar spinner, as a ring of dots that turns. */
const SPINNER = createElement("svg", { xmlns: "http://www.w3.org/2000/svg", width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", "aria-hidden": "true", className: "animate-spin" },
  createElement("path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }));

const cn = (...c) => c.filter(Boolean).join(" ");
const isAction = (a) => a && typeof a === "object" && !isValidElement(a) && "label" in a;
const darkScheme = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

function useTheme(theme) {
  const [dark, setDark] = useState(() => (theme === "dark" ? true : theme === "system" ? darkScheme() : false));
  useEffect(() => {
    if (theme !== "system") { setDark(theme === "dark"); return; }
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setDark(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [theme]);
  return dark ? "dark" : "light";
}

/** `(prefers-reduced-motion: reduce)`, live. */
function useReducedMotion() {
  const query = () => typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [reduce, setReduce] = useState(() => !!query()?.matches);
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const update = () => setReduce(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduce;
}

function useViewportWidth() {
  const [width, setWidth] = useState(() => (typeof innerWidth === "number" ? innerWidth : 402));
  useEffect(() => {
    const update = () => setWidth(innerWidth);
    addEventListener("resize", update);
    return () => removeEventListener("resize", update);
  }, []);
  return width;
}

function offsets(value, fallback) {
  const px = (v) => (typeof v === "number" ? v : parseFloat(v)) || 0;
  if (value == null) return { top: fallback, right: fallback, bottom: fallback, left: fallback };
  if (typeof value !== "object") return { top: px(value), right: px(value), bottom: px(value), left: px(value) };
  const out = {};
  for (const k of ["top", "right", "bottom", "left"]) out[k] = value[k] === undefined ? fallback : px(value[k]);
  return out;
}

export function Toaster(props) {
  const {
    invert, position = "bottom-right", expand = false, closeButton, className, offset, mobileOffset, theme = "light",
    richColors, duration, style = {}, visibleToasts = VISIBLE_TOASTS, toastOptions = {}, gap = GAP, icons = {},
    swipeDirections, dir = "ltr", hotkey = ["altKey", "KeyT"], containerAriaLabel = "Notifications",
  } = props;
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const scheme = useTheme(theme);
  const width = useViewportWidth();
  const still = useReducedMotion();
  useEffect(() => {
    const before = defaults;
    defaults = { ...defaults, duration: toastOptions.duration ?? duration ?? TOAST_LIFETIME };
    return () => { defaults = before; };
  }, [duration, toastOptions.duration]);
  // sonner's <section>: a region named "Notifications alt+T", there before any toast (Chrome's tree has it empty)
  const region = { role: "region", "aria-label": `${containerAriaLabel} ${hotkey.join("+").replace(/Key/g, "").replace(/Digit/g, "")}` };
  if (!list.length) return createElement("nn-toaster", region);

  const [y, x] = position.split("-");
  const mobile = width <= 600;
  const off = mobile ? offsets(mobileOffset, MOBILE_VIEWPORT_OFFSET) : offsets(offset, VIEWPORT_OFFSET);
  // sonner's stylesheet puts its toaster at z-index 999999999 (above the app's sheets and dialogs; native compares it
  // with theirs: dom/NNToasts.level, Presentation/NNToast.swift)
  // (and sonner's `box-sizing: border-box; padding: 0; margin: 0; list-style: none` on its <ol>: the UA's 1em block
  // margins put the stack 16px further from its edge, 32px above the viewport's bottom instead of sonner's 16)
  const anchor = { position: "fixed", zIndex: style?.zIndex ?? 999999999, boxSizing: "border-box", padding: 0, margin: 0, listStyle: "none", [y]: off[y] };
  if (mobile) Object.assign(anchor, { left: off.left, right: off.right });
  else if (x === "left") Object.assign(anchor, { left: off.left, width: TOAST_WIDTH });
  else if (x === "center") Object.assign(anchor, { left: Math.max(0, (width - TOAST_WIDTH) / 2), width: TOAST_WIDTH });
  else Object.assign(anchor, { right: off.right, width: TOAST_WIDTH });
  const open = expand || expanded;
  const swipe = swipeDirections ?? [y, x].filter((d) => d && d !== "center");
  const live = list.filter((t) => !t.removed);
  const vars = { ...style, ...(toastOptions.style || {}) };
  const palette = THEMES[(invert ? (scheme === "dark" ? "light" : "dark") : scheme)];

  const cards = list.map((t) => {
    const index = Math.max(0, live.indexOf(t));
    const type = t.type === "default" ? undefined : t.type;
    const styled = !(t.jsx || t.unstyled || toastOptions.unstyled);
    const rich = (t.richColors ?? richColors) && palette[t.type];
    const bg = rich ? palette[t.type][0] : vars["--normal-bg"] ?? palette.bg;
    const border = rich ? palette[t.type][1] : vars["--normal-border"] ?? palette.border;
    const text = rich ? palette[t.type][2] : vars["--normal-text"] ?? palette.text;
    const behind = styled && !open && index > 0;
    const fade = still ? STILL : FADE;
    const part = (s) => (behind ? { ...s, ...fade, opacity: 0 } : { ...s, ...fade, opacity: 1 });
    const classNames = { ...(toastOptions.classNames || {}), ...(t.classNames || {}) };
    const showClose = (t.closeButton ?? toastOptions.closeButton ?? closeButton) && !t.jsx && t.type !== "loading";
    const icon = t.icon !== undefined ? t.icon : t.type === "loading" ? icons.loading ?? SPINNER : icons[t.type] ?? ICONS[t.type];
    const dismissible = t.dismissible !== false;
    const title = typeof t.title === "function" ? t.title() : t.title;
    const description = typeof t.description === "function" ? t.description() : t.description;
    const button = { borderRadius: 4, paddingLeft: 8, paddingRight: 8, height: 24, fontSize: 12, fontWeight: 500, borderWidth: 0,
      display: "flex", alignItems: "center", flexShrink: 0, marginLeft: dir === "rtl" ? 0 : "auto", marginRight: dir === "rtl" ? "auto" : 0 };
    const children = [
      showClose ? createElement("button", {
        key: "close", type: "button", "aria-label": toastOptions.closeButtonAriaLabel ?? "Close toast", "data-close-button": true,
        className: cn(classNames.closeButton),
        style: styled ? part({ position: "absolute", left: dir === "rtl" ? undefined : 0, right: dir === "rtl" ? 0 : undefined, top: 0,
          height: 20, width: 20, display: "flex", justifyContent: "center", alignItems: "center", padding: 0, color: text,
          background: bg, borderWidth: 1, borderStyle: "solid", borderColor: border, borderRadius: "50%", zIndex: 1,
          transform: dir === "rtl" ? "translate(35%, -35%)" : "translate(-35%, -35%)" }) : undefined,
        onClick: dismissible ? () => dismiss(t.id) : undefined,
      }, icons.close ?? CLOSE) : null,
      icon && t.icon !== null ? createElement("div", {
        key: "icon", "data-icon": "", className: cn(classNames.icon),
        style: styled ? part({ display: "flex", height: 16, width: 16, position: "relative", justifyContent: "flex-start", alignItems: "center",
          flexShrink: 0, marginLeft: dir === "rtl" ? 4 : -3, marginRight: dir === "rtl" ? -3 : 4 }) : undefined,
      }, icon) : null,
      createElement("div", {
        key: "content", "data-content": "", className: cn(classNames.content),
        style: styled ? part({ display: "flex", flexDirection: "column", gap: 2, flexGrow: 1, flexShrink: 1, minWidth: 0 }) : undefined,
      },
      createElement("div", { "data-title": "", className: cn(classNames.title), style: styled ? { fontWeight: 500, lineHeight: 1.5 } : undefined },
        t.jsx ?? title),
      description != null && description !== "" ? createElement("div", {
        "data-description": "", className: cn(toastOptions.descriptionClassName, t.descriptionClassName, classNames.description),
        style: styled ? { fontWeight: 400, lineHeight: 1.4, color: rich ? undefined : palette.description } : undefined,
      }, description) : null),
      isValidElement(t.cancel) ? cloneElement(t.cancel, { key: "cancel" }) : isAction(t.cancel) ? createElement("button", {
        key: "cancel", type: "button", "data-button": true, "data-cancel": true, className: cn(classNames.cancelButton),
        style: { ...(styled ? part({ ...button, color: text, background: palette.cancel }) : {}), ...(t.cancelButtonStyle || toastOptions.cancelButtonStyle) },
        onClick: (e) => { if (!dismissible) return; if (t.cancel.onClick) t.cancel.onClick(e); remove(t.id); },
      }, t.cancel.label) : null,
      isValidElement(t.action) ? cloneElement(t.action, { key: "action" }) : isAction(t.action) ? createElement("button", {
        key: "action", type: "button", "data-button": true, "data-action": true, className: cn(classNames.actionButton),
        style: { ...(styled ? part({ ...button, color: bg, background: text }) : {}), ...(t.actionButtonStyle || toastOptions.actionButtonStyle) },
        onClick: (e) => { if (t.action.onClick) t.action.onClick(e); if (!e.defaultPrevented) remove(t.id); },
      }, t.action.label) : null,
    ];
    const cardStyle = styled ? {
      padding: 16, background: bg, borderWidth: 1, borderStyle: "solid", borderColor: border, color: text,
      borderRadius: vars["--border-radius"] ?? 8, boxShadow: "0px 4px 12px rgba(0, 0, 0, 0.1)", width: "100%", fontSize: 13,
      display: "flex", alignItems: "center", gap: 6, fontFamily: FONT,
    } : {};
    return createElement("li", {
      key: t.id, tabIndex: 0, "data-sonner-toast": "", "data-styled": styled, "data-mounted": true, "data-removed": !!t.removed,
      "data-visible": index + 1 <= visibleToasts, "data-y-position": y, "data-x-position": x, "data-index": index,
      "data-front": index === 0, "data-expanded": open, "data-type": type, "data-rich-colors": !!(t.richColors ?? richColors),
      "data-dismissible": dismissible, "data-swipe-out": !!t.swipeDirection, "data-swipe-direction": t.swipeDirection,
      "data-testid": t.testId,
      className: cn(toastOptions.className, t.className, classNames.toast, classNames[t.type || "default"]),
      // the stack moves with sonner's timing (native reads it from the card's transition); no list marker (sonner's
      // toasts are items of its toaster's `list-style: none` list, here cards beside it: toast.custom's too);
      // sonner's `[data-sonner-toast] { box-sizing: border-box }`: the card's `width: 100%` includes its padding and
      // border (content-box made it 34 px wider than the toaster: 404 pt on a 402 pt phone, npm-sample-leftovers)
      style: { listStyle: "none", boxSizing: "border-box", ...cardStyle, transitionDuration: "400ms", transitionTimingFunction: "ease", ...(toastOptions.style || {}), ...(t.style || {}),
        ...(still ? STILL : {}) },
      $nnToast: { id: String(t.id), swipe: dismissible && t.type !== "loading" ? swipe : [], ending: t.removed ? t.swipeDirection || true : false },
    }, children);
  });

  // sonner's own live region (its <section aria-live="polite" aria-relevant="additions text">): screen readers hear
  // each new toast (DOM/NNLiveRegions)
  return createElement("nn-toaster", {
    ...region, "aria-live": "polite", "aria-relevant": "additions text", "aria-atomic": "false",
    onToastSwipe: (e) => { const t = find(isNaN(e.id) ? e.id : Number(e.id)) || find(e.id); if (t) { if (t.onDismiss) t.onDismiss(t); remove(t.id, e.direction); } },
    onToastClosed: (e) => {
      const t = find(isNaN(e.id) ? e.id : Number(e.id)) || find(e.id);
      // a toast shown again under its id while its old card left (after web sonner's unmount: above) is not leaving:
      // that exit was the old card's (native shows the new one once it ends); dropping it here lost the toast
      if (!t || !t.removed) return;
      exits.delete(t.id);
      toasts = toasts.filter((x) => x !== t);
      emit();
    },
    onToastInteract: (e) => { interacting = !!e.active; updatePause(); },
    onToastTap: (e) => { const next = e.id != null && live.length > 1; if (next !== expanded) { expanded = next; updatePause(); emit(); } },
  },
  createElement("ol", {
    key: "viewport", dir, "data-sonner-toaster": true, "data-sonner-theme": scheme, "data-y-position": y, "data-x-position": x,
    "aria-label": "Notifications", className, style: anchor,
    $nnToastViewport: { edge: y, gap, peek: gap, scale: 0.05, origin: "center", visible: visibleToasts, enter: 1, expanded: open },
  }),
  ...cards);
}

export default Toaster;
