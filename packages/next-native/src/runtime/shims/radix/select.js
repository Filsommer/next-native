// Select.Value shows the selected ItemText. A hidden input submits the value.
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useState } from "react";
import { usePopupFocus } from "../base-ui/overlay.js";
import { useControlled, textOf, withBaseUI } from "../base-ui/utils.js";
import { RadixRoot, positionedContent, radixArrow, radixPortal, useRadixRoot } from "./overlay.js";
import { checkedState, flag, hiddenInput, names, openState, part, scope } from "./utils.js";

const SelectContext = createContext(null);
const ItemContext = createContext(null);
const useSelect = () => useContext(SelectContext);

function Root(props) {
  const { value, defaultValue, onValueChange, open, defaultOpen, onOpenChange, name, disabled = false, required, form, children } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange && ((v) => onValueChange(v)));
  const ctx = useRadixRoot({ open, defaultOpen, onOpenChange }, "select", { keepMounted: true });
  const [labels, setLabels] = useState(() => new Map()); // value → the ItemText's children
  const register = useCallback((v, node) => {
    setLabels((m) => (m.has(v) && textOf(m.get(v)) === textOf(node) ? m : new Map(m).set(v, node)));
  }, []);
  const empty = current == null || current === "";
  const choose = (v, e) => {
    if (v !== current) setValue(v);
    ctx.setOpen(false, "item-press", e);
  };
  const s = { value: current, empty, disabled, required, choose, register, labels, ctx };
  return createElement(SelectContext.Provider, { value: s },
    createElement(RadixRoot, { ctx }, children, hiddenInput(name, empty ? "" : current, form)));
}

function Trigger(props) {
  const s = useSelect();
  const disabled = s.disabled || props.disabled;
  return part("button", props, {
    type: "button", role: "combobox", "aria-expanded": s.ctx.open, "aria-required": s.required || undefined, "aria-autocomplete": "none",
    disabled: disabled || undefined, "data-state": openState(s.ctx.open), "data-disabled": flag(disabled), "data-placeholder": flag(s.empty),
    $nnTrigger: s.ctx.id, $nnPart: "trigger",
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) s.ctx.setOpen(!s.ctx.open, "trigger-press", e); }),
  });
}

function Value(props) {
  const s = useSelect();
  const { placeholder, children, ...rest } = props;
  const content = s.empty ? placeholder : children !== undefined ? children : s.labels.get(s.value);
  return part("span", { ...rest, children: content ?? null }, { style: { pointerEvents: "none" } });
}

function Content(props) {
  const s = useSelect();
  // Radix's Select keeps CONTENT_MARGIN 10 from the viewport's edges in both positions (its popper position defaults
  // collisionPadding to it, and align to "start"); its other positioners default to 0 (overlay.js)
  const { position = "item-aligned", collisionPadding = 10, ...rest } = props;
  const popper = position === "popper";
  return positionedContent(s.ctx, { collisionPadding, ...(popper ? { align: "start" } : {}), ...rest }, {
    prefix: "select", role: "listbox", own: popper ? {} : { "data-side": undefined, "data-align": undefined },
  });
}

function Item(props) {
  const s = useSelect();
  const { value, disabled, textValue, ...rest } = props;
  const selected = s.value === value;
  const highlighted = s.ctx.open && selected && !disabled;
  const ref = usePopupFocus(highlighted);
  return createElement(ItemContext.Provider, { value: { value, selected } }, part("div", rest, {
    ref, "data-highlighted": flag(highlighted),
    role: "option", "aria-selected": selected, tabIndex: disabled ? undefined : -1,
    checked: selected, label: textValue || undefined, disabled: disabled || undefined,
    "aria-disabled": disabled || undefined, "data-state": checkedState(selected), "data-disabled": flag(disabled),
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) s.choose(value, e); }),
  }));
}

function ItemText(props) {
  const s = useSelect();
  const item = useContext(ItemContext);
  useLayoutEffect(() => { if (item) s.register(item.value, props.children); });
  return part("span", props, {});
}

function ItemIndicator(props) {
  const item = useContext(ItemContext);
  const { forceMount, ...rest } = props;
  if (!(item && item.selected) && !forceMount) return null;
  return part("span", rest, { "aria-hidden": true });
}

export const { Icon, Portal, Viewport, Group, Label, Separator, ScrollUpButton, ScrollDownButton, Arrow, Select, SelectTrigger, SelectValue, SelectIcon, SelectPortal, SelectContent, SelectViewport,
  SelectGroup, SelectLabel, SelectItem, SelectItemText, SelectItemIndicator, SelectSeparator, SelectScrollUpButton, SelectScrollDownButton,
  SelectArrow } = names("Select", {
  Root, Trigger, Value, Content, Item, ItemText, ItemIndicator,
  Icon: (props) => part("span", { children: "▼", ...props }, { "aria-hidden": true }),
  Portal: (props) => radixPortal(useSelect().ctx, props),
  Viewport: (props) => part("div", props, { role: "presentation", "data-radix-select-viewport": "", style: { position: "relative", flex: 1, overflow: "hidden auto" } }),
  Group: (props) => part("div", props, { role: "group" }),
  Label: (props) => part("div", props, {}),
  Separator: (props) => part("div", props, { "aria-hidden": true }),
  ScrollUpButton: () => null,
  ScrollDownButton: () => null,
  Arrow: radixArrow,
});
export { Root, Trigger, Value, Content, Item, ItemText, ItemIndicator };
export const createSelectScope = scope();
