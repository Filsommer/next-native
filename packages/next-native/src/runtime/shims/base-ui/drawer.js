// @base-ui/react/drawer: a native sheet (UISheetPresentationController; a bottom sheet on the web too, SPEC §10.1).
// `snapPoints` become its detents (fractions of the viewport height, pixels, or "px"/"rem" strings); without them the
// detent is the content's height. Swipes and the stacking of nested drawers are the system's. No system grabber: Base UI's
// Drawer has no handle part, so on the web a handle is one the app draws in its popup (Edge's phone sheet), and Chrome
// shows that one only (as vaul.js: `grabber={false}`).
// `--native-presentation: inline` draws the app's CSS instead.
import { createContext, createElement, useContext } from "react";
import { makeDialog } from "./dialog.js";
import { OverlayRoot, namespace, renderPortal, renderViewport, useOverlay, useOverlayRoot } from "./overlay.js";
import { approximate, renderPart, useControlled } from "./utils.js";

const base = makeDialog("drawer", "Drawer");
const SnapContext = createContext(null);

function Root(props) {
  const { snapPoints, snapPoint, defaultSnapPoint, onSnapPointChange, swipeDirection = "down" } = props;
  const [snap, setSnap] = useControlled(snapPoint, defaultSnapPoint ?? (snapPoints ? snapPoints[0] : null), onSnapPointChange);
  if (swipeDirection !== "down") approximate("drawer-direction", `Drawer swipeDirection="${swipeDirection}" is presented as a bottom sheet`);
  // disablePointerDismissal blocks outside presses only.
  const ctx = useOverlayRoot(props, "drawer", { swipeDirection, swipeDismissible: true });
  return createElement(SnapContext.Provider, { value: { snapPoints, snap, setSnap } },
    createElement(OverlayRoot, { ctx }, props.children));
}

function Portal(props) {
  const ctx = useOverlay("Drawer.Portal");
  const s = useContext(SnapContext) || {};
  return renderPortal(ctx, props, {
    grabber: false,
    snapPoints: s.snapPoints ? s.snapPoints.map(String) : undefined,
    snapPoint: s.snap != null ? String(s.snap) : undefined,
    // native sends the detent's index: the app gets its own snap point value back
    onSnapPointChange: s.snapPoints ? (e) => s.setSnap(s.snapPoints[e.index] ?? null) : undefined,
  });
}

// Base UI's DrawerPopup and DrawerBackdrop set these inline; shadcn's drawer classes read them (`--stack-*`,
// `--translate-y`, the overlay's opacity, the closing transition's duration). Values at rest: no swipe, no nested drawer.
const POPUP_VARS = { "--drawer-swipe-movement-x": "0px", "--drawer-swipe-movement-y": "0px", "--drawer-snap-point-offset": "0px",
  "--drawer-swipe-strength": "1", "--nested-drawers": "0", "--drawer-swipe-progress": "0" };
const withVars = (style, vars) => (typeof style === "function" ? (state) => ({ ...vars, ...style(state) }) : { ...vars, ...style });

function Popup(props) {
  const ctx = useOverlay("Drawer.Popup");
  return createElement(base.Popup, { "data-swipe-direction": ctx.swipeDirection, ...props, style: withVars(props.style, POPUP_VARS) });
}
function Backdrop(props) {
  return createElement(base.Backdrop, { ...props, style: withVars(props.style, { "--drawer-swipe-progress": "0", "--drawer-swipe-strength": "1" }) });
}
const Content = (props) => renderPart("div", props, {}, {});
const Viewport = (props) => renderViewport(useOverlay("Drawer.Viewport"), props);
const Provider = ({ children }) => children;
const Indent = (props) => renderPart("div", props, {}, {});
const IndentBackground = (props) => renderPart("div", props, {}, {});
const SwipeArea = () => null;
const VirtualKeyboardProvider = ({ children }) => children;

export const { Drawer, DrawerRoot, DrawerTrigger, DrawerPortal, DrawerBackdrop, DrawerPopup, DrawerViewport, DrawerContent,
  DrawerTitle, DrawerDescription, DrawerClose, DrawerProvider, DrawerIndent, DrawerIndentBackground, DrawerSwipeArea,
  DrawerVirtualKeyboardProvider } = namespace("Drawer", {
  ...base, Root, Portal, Popup, Backdrop, Content, Viewport, Provider, Indent, IndentBackground, SwipeArea, VirtualKeyboardProvider,
});
export const createDrawerHandle = base.createHandle;
