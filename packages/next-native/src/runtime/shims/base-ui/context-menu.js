// A long press opens the app's popup at the finger.
import { createElement } from "react";
import { menuParts } from "./menu.js";
import { OverlayRoot, namespace, useOverlay, useOverlayRoot } from "./overlay.js";
import { renderPart } from "./utils.js";

function Root(props) {
  const ctx = useOverlayRoot({ modal: false, ...props }, "context-menu", { keepMounted: true });
  return createElement(OverlayRoot, { ctx }, props.children);
}

function Trigger(props) {
  const ctx = useOverlay("ContextMenu.Trigger");
  return renderPart("div", props, { open: ctx.open }, { $nnTrigger: ctx.id, $nnPart: "trigger", "data-popup-open": ctx.open ? "" : undefined });
}

export const { ContextMenu, ContextMenuRoot, ContextMenuTrigger, ContextMenuPortal, ContextMenuPositioner, ContextMenuPopup,
  ContextMenuArrow, ContextMenuBackdrop, ContextMenuItem, ContextMenuLinkItem, ContextMenuCheckboxItem,
  ContextMenuCheckboxItemIndicator, ContextMenuRadioGroup, ContextMenuRadioItem, ContextMenuRadioItemIndicator,
  ContextMenuGroup, ContextMenuGroupLabel, ContextMenuSubmenuRoot, ContextMenuSubmenuTrigger } = namespace("ContextMenu", {
  ...menuParts, Root, Trigger,
});
