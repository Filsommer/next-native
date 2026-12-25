// DropdownMenu and ContextMenu render the app's popup. Preventing onSelect keeps it open.
import { createContext, createElement, useContext } from "react";
import { useOverlay } from "../base-ui/overlay.js";
import { withBaseUI } from "../base-ui/utils.js";
import { RadixRoot, positionedContent, radixArrow, radixPortal, radixTrigger, useRadixRoot } from "./overlay.js";
import { checkedState, flag, names, openState, part } from "./utils.js";

const IndicatorContext = createContext(null);
const RadioContext = createContext(null);

/** Closes this menu and the menus it is nested in (an item was chosen). */
function closeAll(ctx, event) {
  for (let m = ctx; m; m = m.parentMenu) m.setOpen(false, "item-press", event);
}

function item(name, props, role, { checked, onChoose } = {}) {
  const ctx = useOverlay(name);
  const { disabled, onSelect, textValue, ...rest } = props;
  const el = part("div", rest, {
    role: role === "checkbox" ? "menuitemcheckbox" : role === "radio" ? "menuitemradio" : "menuitem",
    tabIndex: -1,
    checked: checked === undefined ? undefined : checked === true,
    disabled: disabled || undefined,
    "aria-disabled": disabled || undefined,
    "aria-checked": checked === undefined ? undefined : checked === "indeterminate" ? "mixed" : checked,
    "data-state": checked === undefined ? undefined : checkedState(checked),
    "data-disabled": flag(disabled),
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      if (onSelect) onSelect(e);
      if (onChoose) onChoose(e);
      if (!e.defaultPrevented) closeAll(ctx, e);
    }),
  });
  return checked === undefined ? el : createElement(IndicatorContext.Provider, { value: checked }, el);
}

/** The parts of a Radix menu (`content`: the Content's default side / align and own attributes, Menubar's). */
export function menuParts(name, kind, prefix, content = kind === "menu" ? {} : { side: "right", align: "start" }) {
  function Root(props) {
    const ctx = useRadixRoot(props, kind, { keepMounted: true, parentMenu: null });
    return createElement(RadixRoot, { ctx }, props.children);
  }
  function Sub(props) {
    const parent = useOverlay(`${name}.Sub`);
    const ctx = useRadixRoot(props, "menu", { keepMounted: true, parentMenu: parent }, false);
    return createElement(RadixRoot, { ctx }, props.children);
  }
  return {
    Root,
    Trigger: kind === "menu"
      ? (props) => radixTrigger(useOverlay(`${name}.Trigger`), props, { popup: "menu" })
      : (props) => {
        const ctx = useOverlay(`${name}.Trigger`);
        const { disabled, ...rest } = props;
        return part("span", rest, { $nnTrigger: ctx.id, $nnPart: "trigger", "data-state": openState(ctx.open), "data-disabled": flag(disabled) });
      },
    Portal: (props) => radixPortal(useOverlay(`${name}.Portal`), props),
    Content: (props) => positionedContent(useOverlay(`${name}.Content`), props, {
      prefix, role: "menu", ...content, own: { "aria-orientation": "vertical", ...content.own },
    }),
    Arrow: radixArrow,
    Group: (props) => part("div", props, { role: "group" }),
    Label: (props) => part("div", props, {}),
    Item: (props) => item(`${name}.Item`, props, "item"),
    CheckboxItem(props) {
      const { checked = false, onCheckedChange, ...rest } = props;
      return item(`${name}.CheckboxItem`, rest, "checkbox", {
        checked, onChoose: () => onCheckedChange && onCheckedChange(checked === "indeterminate" ? true : !checked),
      });
    },
    RadioGroup(props) {
      const { value, onValueChange, ...rest } = props;
      return createElement(RadioContext.Provider, { value: { value, onValueChange } }, part("div", rest, { role: "group" }));
    },
    RadioItem(props) {
      const group = useContext(RadioContext);
      const { value, ...rest } = props;
      const checked = !!group && group.value === value;
      return item(`${name}.RadioItem`, rest, "radio", { checked, onChoose: () => group && group.onValueChange && group.onValueChange(value) });
    },
    ItemIndicator(props) {
      const checked = useContext(IndicatorContext);
      const { forceMount, ...rest } = props;
      if (!checked && !forceMount) return null;
      return part("span", rest, { "data-state": checkedState(checked) });
    },
    Separator: (props) => part("div", props, { role: "separator", "aria-orientation": "horizontal" }),
    Sub,
    SubTrigger(props) {
      const ctx = useOverlay(`${name}.SubTrigger`);
      const { disabled, textValue, ...rest } = props;
      return part("div", rest, {
        role: "menuitem", tabIndex: -1, "aria-haspopup": "menu", "aria-expanded": ctx.open, $nnTrigger: ctx.id,
        disabled: disabled || undefined, "data-state": openState(ctx.open), "data-disabled": flag(disabled),
        onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) ctx.setOpen(!ctx.open, "trigger-press", e); }),
      });
    },
    SubContent: (props) => positionedContent(useOverlay(`${name}.SubContent`), props, {
      prefix, role: "menu", side: "right", align: "start", own: { "aria-orientation": "vertical" },
    }),
  };
}

export const dropdownMenuParts = menuParts("DropdownMenu", "menu", "dropdown-menu");
export const contextMenuParts = menuParts("ContextMenu", "context-menu", "context-menu");
