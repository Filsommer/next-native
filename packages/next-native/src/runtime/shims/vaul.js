// vaul (shadcn's Drawer; popular-libs-shim-audit row 7): a native bottom sheet over the Radix Dialog shim
// (radix/overlay.js) with the Base UI Drawer's native machinery (kind "drawer": a UISheetPresentationController with a
// detent per snap point on iOS, NNSheetLayer's sheet on Android). Drags, flicks, snapping and the scrim are the
// system's; vaul's own pointer tracking, transforms, body styles and the rest of its injected <style> (its handle rules
// apply: HANDLE_CSS) are not used. The web build
// keeps the real vaul.
//   * snapPoints (fractions of the screen's height, "px" strings) → the sheet's detents; activeSnapPoint /
//     setActiveSnapPoint as vaul's (controlled or not; setActiveSnapPoint hears a settle on another detent);
//     fadeFromIndex (default: the last) → the detents below it are not dimmed (`fadeFrom`)
//   * events in vaul's order: open → onOpenChange(true); a close (a swipe, the overlay, Escape / back, Close) →
//     onClose, onOpenChange(false), and 500 ms later setActiveSnapPoint(snapPoints[0]); onAnimationEnd 500 ms after
//     each (vaul's timers)
//   * dismissible={false}: nothing the user does closes it (swipes resist, Close and Escape do nothing), as vaul's
//   * modal={false}: a persistent sheet (the page takes touches, a tap there keeps it up; no Overlay); nested Roots
//     stack (NestedRoot)
//   * the content keeps its max-height in the sheet (`keepsHeight`: shadcn's max-h-[80vh], a list scrolling inside)
//   * the app's handle is the grabber (shadcn's bar, Drawer.Handle, which cycles the snap points on a tap): the
//     system's is hidden (`grabber={false}`)
//   * direction top / left / right: a bottom sheet too; shouldScaleBackground: the page is not scaled (LIMITS)
import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useOverlay } from "./base-ui/overlay.js";
import { approximate } from "./base-ui/utils.js";
import { RadixRoot, dialogContent, radixClose, radixDescription, radixOverlay, radixPortal, radixTitle, radixTrigger, useRadixRoot } from "./radix/overlay.js";
import { part } from "./radix/utils.js";

const DURATION = 500; // vaul's TRANSITIONS.DURATION (0.5 s): its onAnimationEnd and snap point reset timers
const DrawerContext = createContext(null);

/** vaul's useControllableState: a controlled value calls onChange only when it changes; an uncontrolled one sets it. */
function useVaulState(prop, defaultProp, onChange) {
  const [inner, setInner] = useState(defaultProp);
  const controlled = prop !== undefined;
  const value = controlled ? prop : inner;
  const latest = useRef(); latest.current = { value, onChange };
  const set = useRef((next) => {
    const { value: current, onChange: cb } = latest.current;
    if (next === current) return;
    latest.current.value = next;
    if (cb) cb(next);
    if (!controlled) setInner(next);
  }).current;
  return [value, set];
}

export function Root(props) {
  const { children, open: openProp, defaultOpen = false, onOpenChange, snapPoints, activeSnapPoint: snapProp, setActiveSnapPoint: onSnap,
    fadeFromIndex = snapPoints && snapPoints.length - 1, dismissible = true, modal = true, direction = "bottom", onClose,
    onAnimationEnd, shouldScaleBackground } = props;
  if (direction !== "bottom") approximate("vaul-direction", `vaul Drawer direction="${direction}" is presented as a bottom sheet`);
  if (shouldScaleBackground) approximate("vaul-scale", "vaul Drawer shouldScaleBackground: the page behind the sheet is not scaled");
  const [snap, setSnap] = useVaulState(snapProp, snapPoints ? snapPoints[0] : undefined, onSnap);
  const [isOpen, setIsOpen] = useVaulState(openProp, defaultOpen, (o) => {
    if (onOpenChange) onOpenChange(o);
    setTimeout(() => onAnimationEnd && onAnimationEnd(o), DURATION);
  });
  const animate = useRef(!defaultOpen); // vaul's shouldAnimate: no enter animation when open from the start
  const live = useRef(); live.current = { dismissible, onClose, snapPoints, setSnap, setIsOpen };
  // vaul's closeDrawer: onClose, closed, the first snap point again once the exit has played
  const closeDrawer = useRef((fromWithin) => {
    const l = live.current;
    if (l.onClose) l.onClose();
    if (!fromWithin) l.setIsOpen(false);
    setTimeout(() => { const s = live.current; if (s.snapPoints) s.setSnap(s.snapPoints[0]); }, DURATION);
  }).current;
  // Radix Dialog's onOpenChange as vaul hands it: the trigger, Close, the overlay, Escape / back, a native swipe
  const ctx = useRadixRoot({ open: isOpen, modal, onOpenChange: (o) => {
    const l = live.current;
    if (!l.dismissible && !o) return;
    if (!o) closeDrawer(true);
    l.setIsOpen(o);
  } }, "drawer");
  const base = ctx.native;
  const points = snapPoints && snapPoints.length ? snapPoints : null;
  const native = useMemo(() => ({
    ...base,
    // kept open: native presents it again (a swipe resisted already; Android's back, a hardware Escape)
    // a non-modal drawer ignores a press on the page (vaul's Content: onPointerDownOutside preventDefault when !modal)
    onDismiss: (e) => (dismissible && (modal || e.reason !== "outside-press") ? base.onDismiss(e) : e.preventDefault()),
    grabber: false,
    keepsHeight: true, // the content's max-height stays (shadcn's max-h-[80vh]): its own list scrolls inside it
    snapPoints: points ? points.map(String) : undefined,
    snapPoint: points && snap != null ? String(snap) : undefined,
    fadeFrom: points && typeof fadeFromIndex === "number" && fadeFromIndex > 0 ? fadeFromIndex : undefined,
    // native sends the detent's index: the app gets its own snap point value back
    onSnapPointChange: points ? (e) => live.current.setSnap(points[e.index] ?? points[0]) : undefined,
  }), [base, dismissible, modal, points, snap, fadeFromIndex]);
  const drawer = { snapPoints: points, snap, setSnap, fadeFromIndex, dismissible, modal, direction, closeDrawer, isOpen, animate: animate.current };
  return createElement(DrawerContext.Provider, { value: drawer },
    createElement(RadixRoot, { ctx: { ...ctx, native, dismissible } }, children));
}

const useDrawer = (part) => {
  const d = useContext(DrawerContext);
  if (!d) throw new Error(`vaul: <Drawer.${part}> must be used within <Drawer.Root>`);
  return d;
};

// the nested drawer stacks on its parent's sheet (vaul scales and moves the parent: the system stacks it)
export const NestedRoot = (props) => createElement(Root, { ...props, nested: true });

export const Trigger = (props) => radixTrigger(useOverlay("Drawer.Trigger"), props);
export const Portal = (props) => radixPortal(useOverlay("Drawer.Portal"), props);
export const Close = (props) => radixClose(useOverlay("Drawer.Close"), props);
export const Title = (props) => radixTitle(props, useOverlay("Drawer.Title"));
export const Description = (props) => radixDescription(props, useOverlay("Drawer.Description"));

/** The overlay (none when not modal, as vaul's); a native sheet draws its own scrim in its place, so one outside the
 * Portal renders nothing (vaul's snap points example). */
export function Overlay(props) {
  const ctx = useOverlay("Drawer.Overlay");
  const d = useDrawer("Overlay");
  if (!d.modal) return null;
  const snaps = d.isOpen && !!d.snapPoints;
  return radixOverlay(ctx, { "data-vaul-overlay": "", "data-vaul-snap-points": String(snaps),
    // vaul's shouldFade: no snap points, or the active one is fadeFromIndex's
    "data-vaul-snap-points-overlay": String(d.isOpen && (!d.snapPoints || d.snapPoints[d.fadeFromIndex] === d.snap)),
    "data-vaul-animate": String(d.animate), ...props }, { outside: false });
}

export function Content(props) {
  const ctx = useOverlay("Drawer.Content");
  const d = useDrawer("Content");
  const { onOpenAutoFocus, ...rest } = props;
  const snaps = d.isOpen && !!d.snapPoints;
  return dialogContent(ctx, {
    "data-vaul-drawer-direction": d.direction, "data-vaul-drawer": "", "data-vaul-delayed-snap-points": String(!!d.snapPoints),
    "data-vaul-snap-points": String(snaps), "data-vaul-custom-container": "false", "data-vaul-animate": String(d.animate), ...rest,
  });
}

// vaul's handle rules, inserted as vaul's module inserts its sheet (its __insertCSS at load: a run-time <style> last in
// the head, web/document.js), so they meet the app's classes in the cascade as in a browser (unlayered: over Tailwind's
// utilities). The rest of vaul's sheet styles the transforms and animations the system's sheet replaces; its
// `(pointer:fine)` hit area does not apply on a touch screen.
const HANDLE_CSS = "[data-vaul-handle]{display:block;position:relative;opacity:.7;background:#e2e2e4;margin-left:auto;margin-right:auto;height:5px;width:32px;border-radius:1rem;touch-action:pan-y}"
  + "[data-vaul-handle]:active,[data-vaul-handle]:hover{opacity:1}"
  + "[data-vaul-handle-hitarea]{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:max(100%,2.75rem);height:max(100%,2.75rem);touch-action:inherit}";
{
  const doc = globalThis.__nnDocument;
  if (doc) { const s = doc.createElement("style"); s.appendChild(doc.createTextNode(HANDLE_CSS)); doc.head.appendChild(s); }
}

/** The drag handle: a tap goes to the next snap point, closes at the last (dismissible), as vaul's. */
export function Handle(props) {
  const d = useDrawer("Handle");
  const { preventCycle = false, children, className, style, ...rest } = props;
  const onClick = () => {
    if (preventCycle) return;
    const points = d.snapPoints;
    if (!points) { if (!d.dismissible) d.closeDrawer(); return; } // (vaul's: closes only a non-dismissible one here)
    const i = points.indexOf(d.snap);
    if (i === points.length - 1 && d.dismissible) { d.closeDrawer(); return; }
    if (i !== -1 && i + 1 < points.length) d.setSnap(points[i + 1]);
  };
  return part("div", { ...rest, className, style,
    children: createElement("span", { "data-vaul-handle-hitarea": "", "aria-hidden": "true" }, children) }, {
    "data-vaul-drawer-visible": String(d.isOpen), "data-vaul-handle": "", "aria-hidden": "true", onClick,
  });
}

export const Drawer = { Root, NestedRoot, Content, Overlay, Trigger, Portal, Handle, Close, Title, Description };
for (const k in Drawer) if (!Drawer[k].displayName) Drawer[k].displayName = `Drawer.${k}`;
