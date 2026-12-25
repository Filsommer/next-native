// Menu and ContextMenu render the app's popup, with submenus beside their triggers (SPEC §10.1).
import { createContext, createElement, useContext } from "react";
import {
  OverlayContext, OverlayRoot, createHandle, namespace, renderArrow, renderBackdrop, renderPopup, renderPortal, renderPositioner,
  renderTrigger, renderViewport, triggerId, useOverlay, useOverlayRoot,
} from "./overlay.js";
import { Separator } from "./separator.js";
import { approximate, renderGroup, renderGroupLabel, renderPart, useControlled, withBaseUI } from "./utils.js";

const ItemContext = createContext({ checked: false });
const RadioContext = createContext(null);

function Root(props) {
  const parent = useContext(OverlayContext);
  if (props.openOnHover) approximate("menu-hover", "Menu openOnHover opens on tap");
  const ctx = useOverlayRoot({ modal: true, ...props }, "menu", { keepMounted: true, parentMenu: parent && parent.kind === "menu" ? parent : null });
  return createElement(OverlayRoot, { ctx }, props.children);
}

/** Closes this menu and the menus it is nested in (an item was chosen). */
function closeAll(ctx, event) {
  for (let m = ctx; m; m = m.parentMenu) m.setOpen(false, "item-press", event);
}

const Trigger = (props) => renderTrigger(useOverlay("Menu.Trigger", props.handle), props);
const Portal = (props) => renderPortal(useOverlay("Menu.Portal"), props);
const Positioner = (props) => renderPositioner(useOverlay("Menu.Positioner"), props, { align: "center" });
// named by its trigger, as Base UI's menu (aria-labelledby: the trigger's id, renderTrigger)
const Popup = (props) => { const ctx = useOverlay("Menu.Popup"); return renderPopup(ctx, props, { role: "menu", "aria-labelledby": triggerId(ctx), "aria-describedby": undefined }); };
const Arrow = (props) => renderArrow(useOverlay("Menu.Arrow"), props);
const Backdrop = (props) => renderBackdrop(useOverlay("Menu.Backdrop"), props);
const Viewport = (props) => renderViewport(useOverlay("Menu.Viewport"), props);

/** An item: `role` is its native kind, `onChoose` what choosing it does besides the user's onClick. */
function item(props, role, { checked, closes, onChoose, tag = "div", own }) {
  const ctx = useOverlay("Menu.Item");
  const { label, closeOnClick = closes, disabled, nativeButton, onClick, ...rest } = props;
  const state = { disabled: !!disabled, highlighted: false, ...(checked === undefined ? {} : { checked }) };
  const el = renderPart(tag, rest, state, {
    role: role === "checkbox" ? "menuitemcheckbox" : role === "radio" ? "menuitemradio" : "menuitem",
    // shadcn paints the pressed row with :focus. Keep it out of the Tab order.
    tabIndex: disabled ? undefined : -1,
    onPointerDown: (e) => {
      if (disabled || e.defaultPrevented) return;
      e.currentTarget.focus({ preventScroll: true });
    },
    label: label || undefined,
    checked: checked === undefined ? undefined : checked,
    "aria-checked": checked === undefined ? undefined : checked, // (Base UI's: a reader hears the state; halo-a11y)
    disabled: disabled || undefined,
    "data-disabled": disabled ? "" : undefined,
    "data-checked": checked ? "" : undefined,
    "data-unchecked": checked === false ? "" : undefined,
    ...own,
    onClick: withBaseUI((e) => {
      if (disabled) return;
      if (onClick) onClick(e);
      if (e.baseUIHandlerPrevented) return;
      if (onChoose) onChoose(e);
      if (closeOnClick) closeAll(ctx, e);
    }),
  });
  return checked === undefined ? el : createElement(ItemContext.Provider, { value: { checked } }, el);
}

const Item = (props) => item(props, "item", { closes: true });
const LinkItem = (props) => item(props, "item", { closes: true, tag: "a" });

function CheckboxItem(props) {
  const { checked: checkedProp, defaultChecked = false, onCheckedChange, ...rest } = props;
  const [checked, setChecked] = useControlled(checkedProp, defaultChecked, onCheckedChange);
  return item(rest, "checkbox", { checked: !!checked, closes: false, onChoose: () => setChecked(!checked) });
}

function RadioGroup(props) {
  const { value, defaultValue, onValueChange, disabled, children, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  return createElement(RadioContext.Provider, { value: { value: current, setValue, disabled } },
    renderPart("div", rest, { disabled: !!disabled }, { role: "group", children }));
}

function RadioItem(props) {
  const group = useContext(RadioContext);
  const { value, ...rest } = props;
  const checked = !!group && Object.is(group.value, value);
  return item({ disabled: group && group.disabled, ...rest }, "radio", {
    checked, closes: false, onChoose: () => group && !checked && group.setValue(value),
  });
}

function indicator(props) {
  const { checked } = useContext(ItemContext);
  const { keepMounted, ...rest } = props;
  if (!checked && !keepMounted) return null;
  return renderPart("span", rest, { checked }, { "aria-hidden": true, "data-checked": checked ? "" : undefined, "data-unchecked": checked ? undefined : "" });
}
const CheckboxItemIndicator = indicator;
const RadioItemIndicator = indicator;

const Group = (props) => renderGroup(props, {});
const GroupLabel = (props) => renderGroupLabel(props, { role: "presentation" });

function SubmenuRoot(props) {
  const parent = useOverlay("Menu.SubmenuRoot");
  const ctx = useOverlayRoot({ modal: false, ...props }, "menu", { keepMounted: true, parentMenu: parent });
  return createElement(OverlayRoot, { ctx }, props.children);
}

function SubmenuTrigger(props) {
  const ctx = useOverlay("Menu.SubmenuTrigger");
  const { label, openOnHover, delay, closeDelay, nativeButton, disabled, ...rest } = props;
  return renderPart("div", rest, { open: ctx.open, disabled: !!disabled, highlighted: false }, {
    role: "menuitem",
    "aria-haspopup": "menu",
    "aria-expanded": ctx.open,
    id: triggerId(ctx),
    $nnTrigger: ctx.id,
    label: label || undefined,
    disabled: disabled || undefined,
    "data-popup-open": ctx.open ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) ctx.setOpen(!ctx.open, "trigger-press", e); }),
  });
}



export const menuParts = {
  Root, Trigger, Portal, Positioner, Popup, Arrow, Backdrop, Viewport, Item, LinkItem, CheckboxItem, CheckboxItemIndicator,
  RadioGroup, RadioItem, RadioItemIndicator, Group, GroupLabel, SubmenuRoot, SubmenuTrigger, Separator, createHandle, Handle: function Handle() { return createHandle(); },
};

export const { Menu, MenuRoot, MenuTrigger, MenuPortal, MenuPositioner, MenuPopup, MenuArrow, MenuBackdrop, MenuViewport, MenuItem,
  MenuLinkItem, MenuCheckboxItem, MenuCheckboxItemIndicator, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator, MenuGroup,
  MenuGroupLabel, MenuSubmenuRoot, MenuSubmenuTrigger } = namespace("Menu", menuParts);
export const createMenuHandle = createHandle;
