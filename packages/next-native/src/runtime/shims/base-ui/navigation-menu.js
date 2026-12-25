// @base-ui/react/navigation-menu: a row of triggers and links whose open item's Content shows in the Viewport of one
// shared Popup (the Portal's nn-overlay, a popover anchored to the open item's trigger; SPEC §10.1). A tap on a trigger
// opens its item (another trigger switches, the same one or a tap outside closes), as a touch does on the web; hover
// intent and the size animation between items need a pointer and a DOM. The Content renders nothing in its Item: it
// hands its props to the Viewport (a small store, so the Viewport re-renders alone).
import { createContext, createElement, useContext, useId, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  OverlayRoot, namespace, renderArrow, renderBackdrop, renderPopup, renderPortal, renderPositioner, transitionAttributes,
  useOverlay, useOverlayRoot,
} from "./overlay.js";
import { changeDetails, renderPart, useControlled, withBaseUI } from "./utils.js";

const RootContext = createContext(null);
const ItemContext = createContext(null);
const useRoot = (part) => {
  const ctx = useContext(RootContext);
  if (!ctx) throw new Error(`Base UI: <NavigationMenu.${part}> must be used within <NavigationMenu.Root>`);
  return ctx;
};

function contentStore() {
  let content = null;
  const listeners = new Set();
  return {
    get: () => content,
    set(next) { if (next !== content) { content = next; listeners.forEach((l) => l()); } },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  };
}

function Root(props) {
  const { value: valueProp, defaultValue = null, onValueChange, orientation = "horizontal", delay, closeDelay, actionsRef,
    onOpenChangeComplete, children, ...rest } = props;
  const [value, setValue] = useControlled(valueProp, defaultValue, onValueChange);
  const open = value != null;
  const overlay = useOverlayRoot({ open, onOpenChange: (o, d) => { if (!o) setValue(null, d); }, modal: false, onOpenChangeComplete, actionsRef }, "popover");
  const store = useMemo(contentStore, []);
  const nested = useContext(RootContext) !== null;
  const ctx = { value, setValue, orientation, store, overlay };
  return createElement(RootContext.Provider, { value: ctx }, createElement(OverlayRoot, { ctx: overlay },
    renderPart(nested ? "div" : "nav", { ...rest, children }, { open, orientation }, { "aria-orientation": nested ? undefined : orientation })));
}

const List = (props) => renderPart("ul", props, { open: useRoot("List").value != null }, {});

function Item(props) {
  const { value: valueProp, ...rest } = props;
  const auto = useId();
  const value = valueProp ?? auto;
  return createElement(ItemContext.Provider, { value }, renderPart("li", rest, {}, {}));
}

function Trigger(props) {
  const root = useRoot("Trigger");
  const value = useContext(ItemContext);
  const { nativeButton, disabled, ...rest } = props;
  const open = root.value != null && root.value === value;
  return renderPart("button", rest, { open, disabled: !!disabled }, {
    type: nativeButton === false ? undefined : "button",
    disabled: disabled || undefined,
    "aria-expanded": open,
    "data-popup-open": open ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    $nnTrigger: open ? root.overlay.id : undefined, // native anchors the popup to the open item's trigger
    $nnPart: "trigger",
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      root.setValue(open ? null : value, changeDetails("trigger-press", e));
    }),
  });
}

function Icon(props) {
  const root = useRoot("Icon");
  const value = useContext(ItemContext);
  const open = root.value != null && root.value === value;
  return renderPart("span", props, { open }, { "aria-hidden": true, "data-popup-open": open ? "" : undefined });
}

function Content(props) {
  const root = useRoot("Content");
  const value = useContext(ItemContext);
  const active = root.value != null && root.value === value;
  useLayoutEffect(() => { if (active) root.store.set({ value, props }); });
  return null;
}

function Viewport(props) {
  const root = useRoot("Viewport");
  const overlay = useOverlay("NavigationMenu.Viewport");
  const content = useSyncExternalStore(root.store.subscribe, root.store.get);
  const open = !!content && root.value === content.value;
  const inner = content ? renderPart("div", content.props, { open, transitionStatus: overlay.transitionStatus }, {
    "data-open": open ? "" : undefined, "data-closed": open ? undefined : "", ...transitionAttributes(overlay),
  }) : null;
  return renderPart("div", { ...props, children: inner }, {}, { $nnPart: "viewport" });
}

function Link(props) {
  const root = useRoot("Link");
  const { active, closeOnClick = false, onClick, ...rest } = props;
  return renderPart("a", rest, { active: !!active }, {
    "data-active": active ? "" : undefined,
    "aria-current": active ? "page" : undefined,
    onClick: withBaseUI((e) => {
      if (onClick) onClick(e);
      if (closeOnClick && !e.baseUIHandlerPrevented) root.setValue(null, changeDetails("link-press", e));
    }),
  });
}

const Portal = (props) => renderPortal(useOverlay("NavigationMenu.Portal"), props);
function Positioner(props) {
  const ctx = useOverlay("NavigationMenu.Positioner");
  // Base UI disables the inset transition until the portal has its first anchor.
  return renderPositioner(ctx, { "data-instant": ctx.transitionStatus === "starting" ? "" : undefined, ...props }, { align: "center" });
}
const Popup = (props) => renderPopup(useOverlay("NavigationMenu.Popup"), props, { role: undefined });
const Arrow = (props) => renderArrow(useOverlay("NavigationMenu.Arrow"), props);
const Backdrop = (props) => renderBackdrop(useOverlay("NavigationMenu.Backdrop"), props);

export const { NavigationMenu, NavigationMenuRoot, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuIcon,
  NavigationMenuContent, NavigationMenuViewport, NavigationMenuLink, NavigationMenuPortal, NavigationMenuPositioner, NavigationMenuPopup,
  NavigationMenuArrow, NavigationMenuBackdrop } = namespace("NavigationMenu", {
  Root, List, Item, Trigger, Icon, Content, Viewport, Link, Portal, Positioner, Popup, Arrow, Backdrop,
});
