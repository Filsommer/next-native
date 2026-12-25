// @ui-sdk/react/drawer: a native sheet (SPEC §10.1, the Base UI Drawer shim's presentation: UISheetPresentationController
// / Material's bottom sheet) with the app's content. `snapPoints` become its detents (fractions of the screen, pixels,
// "…px" / "…rem" / "…%"; "content", or none: the content's height); drags, flings, the grabber and nested sheets are
// the system's. `side` other than the bottom is presented as a bottom sheet (a dev warning says so).
import { createContext, createElement, useContext } from "react";
import { makeDialog } from "./dialog.js";
import { SdkRoot, createController, dialogContent, useOverlay, useSdkRoot } from "./overlay.js";
import { approximate, changeDetails, flag, named, part, useControlled, withBaseUI } from "./utils.js";

const d = makeDialog("drawer", "drawer", "Drawer");
const SnapContext = createContext(null);
const detent = (p) => (typeof p === "string" && p.endsWith("%") ? String(parseFloat(p) / 100) : String(p));

function Drawer(props) {
  const { snapPoints: points, snapPoint, defaultSnapPoint, onSnapPointChange, side = "bottom", modalAbove, driver, expandOnScroll,
    physics, themeColor, preventEdgeSwipe, ...rest } = props;
  const snapPoints = points && points.some((p) => p !== "content") ? points.filter((p) => p !== "content") : undefined;
  const [snap, setSnap] = useControlled(snapPoint, defaultSnapPoint ?? (snapPoints ? snapPoints[0] : null), onSnapPointChange);
  if (side !== "bottom") approximate("ui-sdk-drawer-side", `UI SDK Drawer side="${side}" is presented as a bottom sheet`);
  const ctx = useSdkRoot(rest, "drawer", { modal: true }, { snap: { snapPoints, snap, setSnap } });
  return createElement(SnapContext.Provider, { value: { snapPoints, snap, setSnap } }, createElement(SdkRoot, { ctx }, props.children));
}

function DrawerContent(props) {
  const ctx = useOverlay("DrawerContent");
  const s = useContext(SnapContext) || {};
  const expanded = !!s.snapPoints && s.snap === s.snapPoints[s.snapPoints.length - 1];
  return dialogContent(ctx, "drawer", props, {
    state: { snapPoint: s.snap ?? null, expanded, dragging: false, side: "bottom", interactive: true, presentation: undefined },
    own: { "data-side": "bottom", "data-snap-point": s.snap != null ? String(s.snap) : undefined, "data-expanded": flag(expanded),
      "data-interactive": "", "data-presentation": undefined },
    attrs: {
      snapPoints: s.snapPoints ? s.snapPoints.map(detent) : undefined,
      snapPoint: s.snap != null ? detent(s.snap) : undefined,
      // native sends the detent's index: the app gets its own snap point value back
      onSnapPointChange: s.snapPoints ? (e) => s.setSnap(s.snapPoints[e.index] ?? null, changeDetails("swipe", e)) : undefined,
    },
  });
}

/** The handle: a press moves to the next snap point (the system's grabber does the same on the sheet's edge). */
function DrawerHandle(props) {
  const s = useContext(SnapContext) || {};
  const list = s.snapPoints || [];
  const i = list.indexOf(s.snap);
  const expanded = list.length > 0 && i === list.length - 1;
  return part("button", "drawer-handle", props, { snapPoint: s.snap ?? null, canExpand: i < list.length - 1, canCollapse: i > 0 }, {
    type: "button",
    "aria-label": "Resize",
    "data-snap-point": s.snap != null ? String(s.snap) : undefined,
    "data-expanded": flag(expanded),
    onClick: withBaseUI((e) => {
      if (e.baseUIHandlerPrevented || !list.length) return;
      s.setSnap(list[(i + 1) % list.length], changeDetails("handle", e));
    }),
  });
}

/** The outlet (the page pushed back behind a drawer): the system's sheet does that on iOS; renders its children. */
const DrawerOutlet = (props) => part("div", "drawer-outlet", props, { open: false }, {});

named({ Drawer, DrawerContent, DrawerHandle, DrawerOutlet });
export { Drawer, DrawerContent, DrawerHandle, DrawerOutlet };
export const { DrawerTrigger, DrawerBackdrop, DrawerTitle, DrawerDescription, DrawerClose, DrawerShortcut } = named({
  DrawerTrigger: d.Trigger, DrawerBackdrop: d.Backdrop, DrawerTitle: d.Title, DrawerDescription: d.Description, DrawerClose: d.Close,
  DrawerShortcut: d.Shortcut,
});
export const createDrawerController = createController;
export const sheetPhysics = {};
