// Select renders the app's list. Multiple selection keeps it open. A hidden input submits the value.
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  OverlayRoot, namespace, renderArrow, renderBackdrop, renderPopup, renderPortal, renderPositioner, renderTrigger,
  useOverlay, useOverlayRoot, usePopupFocus,
} from "./overlay.js";
import { Separator } from "./separator.js";
import { changeDetails, renderGroup, renderGroupLabel, renderPart, textOf, useControlled, withBaseUI } from "./utils.js";

const SelectContext = createContext(null);
const ItemContext = createContext({ selected: false });
const useSelect = () => useContext(SelectContext);

/** `items`: `{value: label}` or `[{value, label}]` (or groups `[{items: […]}]`) → Map value → label. */
function labelsOf(items) {
  const out = new Map();
  if (!items) return out;
  if (!Array.isArray(items)) { for (const k in items) out.set(k, items[k]); return out; }
  for (const it of items) {
    if (it && Array.isArray(it.items)) for (const sub of it.items) out.set(sub.value, sub.label);
    else if (it && typeof it === "object") out.set(it.value, it.label);
  }
  return out;
}

// FilterProvider owns the search string, independently of the selected value.
// Keep the items mounted while filtering so a new query can bring them back.
const FilterContext = createContext(null);
function FilterProvider({ children, filter, locale, value, defaultValue = "", onValueChange }) {
  const [query, setQuery] = useControlled(value, defaultValue, onValueChange);
  const search = query.trim();
  const collator = useMemo(() => filter === undefined
    ? new Intl.Collator(locale, { usage: "search", sensitivity: "base", ignorePunctuation: true })
    : null, [filter, locale]);
  function matches(label) {
    if (!search || filter === null) return true;
    if (filter) return filter(label, search);
    // Base UI compares windows of the original query length, before ignoring punctuation.
    for (let i = 0; i + search.length <= label.length; i++) {
      if (collator.compare(label.slice(i, i + search.length), search) === 0) return true;
    }
    return false;
  }
  return createElement(FilterContext.Provider, { value: { query, setQuery, matches } }, children);
}

function Input(props) {
  const { query, setQuery } = useSelect().filter;
  return renderPart("input", props, {}, {
    value: query, role: "combobox", autoComplete: "off", "aria-autocomplete": "list",
    onChange: withBaseUI((e) => {
      if (!e.baseUIHandlerPrevented) setQuery(e.target.value, changeDetails(e.target.value === "" ? "input-clear" : "input-change", e));
    }),
  });
}

function Empty(props) {
  const { visible } = useSelect();
  return visible ? null : renderPart("div", props, {}, { role: "status" });
}

function Root(props) {
  const { value, defaultValue = null, onValueChange, items, multiple = false, name, disabled = false, readOnly, required,
    isItemEqualToValue, itemToStringLabel, itemToStringValue, form } = props;
  const filter = useContext(FilterContext);
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const ctx = useOverlayRoot({ modal: true, ...props }, "select", { keepMounted: true });
  const [rendered, setRendered] = useState(() => new Map()); // labels the items rendered (no `items` prop)
  const register = useCallback((v, label) => {
    setRendered((m) => (m.get(v) === label ? m : new Map(m).set(v, label)));
  }, []);
  const equal = useCallback((a, b) => (isItemEqualToValue ? a != null && b != null && isItemEqualToValue(a, b) : Object.is(a, b)), [isItemEqualToValue]);
  const isSelected = useCallback((v) => (multiple ? Array.isArray(current) && current.some((c) => equal(c, v)) : equal(current, v)), [current, multiple, equal]);
  const choose = useCallback((v, event) => {
    if (readOnly) return;
    const next = multiple ? (isSelected(v) ? current.filter((c) => !equal(c, v)) : [...(current || []), v]) : v;
    const accepted = setValue(next, changeDetails("item-press", event));
    if (!multiple) ctx.setOpen(false, "item-press", event);
    else if (accepted && filter?.query.trim()) {
      const details = changeDetails("input-clear", event);
      details.isItemPress = true;
      filter.setQuery("", details);
    }
  }, [readOnly, multiple, isSelected, current, equal, setValue, ctx, filter]);
  const labels = useMemo(() => labelsOf(items), [items]);
  const labelOf = useCallback((v) => {
    if (v == null) return null;
    if (labels.has(v)) return labels.get(v);
    if (itemToStringLabel) return itemToStringLabel(v);
    for (const [k, l] of rendered) if (equal(k, v)) return l;
    return typeof v === "object" ? null : String(v);
  }, [labels, rendered, itemToStringLabel, equal]);
  const [visible, setVisible] = useState(0);
  const registerVisible = useCallback(() => {
    setVisible((n) => n + 1);
    return () => setVisible((n) => n - 1);
  }, []);
  if (filter) {
    const { onClosed } = ctx.native;
    ctx.native = { ...ctx.native, onClosed(e) {
      onClosed(e);
      if (filter.query) filter.setQuery("", changeDetails("popup-close"));
    } };
  }
  const sel = { filter, visible, registerVisible, value: current, multiple, disabled, readOnly, required, choose, isSelected, labelOf, register, ctx };
  const stringValue = (v) => (itemToStringValue ? itemToStringValue(v) : v == null ? "" : String(v));
  const hidden = name != null && (multiple ? (current || []) : current == null ? [] : [current]).map((v, i) =>
    createElement("input", { key: i, type: "hidden", name, value: stringValue(v), form }));
  return createElement(SelectContext.Provider, { value: sel },
    createElement(OverlayRoot, { ctx }, filter ? createElement(FilterContext.Provider, { value: null }, props.children) : props.children, hidden || null));
}

function Trigger(props) {
  const s = useSelect();
  const empty = s.multiple ? !(s.value && s.value.length) : s.value == null;
  // Base UI's state attributes: data-placeholder while nothing is chosen (shadcn mutes the trigger's text with it)
  return renderTrigger(s.ctx, { disabled: s.disabled, "data-placeholder": empty ? "" : undefined, ...props }, {
    extraState: { placeholder: empty, value: s.value },
  });
}

function Value(props) {
  const s = useSelect();
  const { placeholder, children, ...rest } = props;
  const empty = s.multiple ? !(s.value && s.value.length) : s.value == null;
  const content = typeof children === "function" ? children(s.value)
    : children !== undefined ? children
    : empty ? placeholder ?? null
    : s.multiple ? s.value.map((v) => textOf(s.labelOf(v))).join(", ")
    : s.labelOf(s.value);
  return renderPart("span", rest, { value: s.value, placeholder: empty }, { "data-placeholder": empty ? "" : undefined, children: content });
}

const Icon = (props) => renderPart("span", props, {}, { "aria-hidden": true });
const Portal = (props) => renderPortal(useSelect().ctx, props);
const Positioner = (props) => {
  const { alignItemWithTrigger, ...rest } = props;
  return renderPositioner(useSelect().ctx, rest);
};
const Popup = (props) => renderPopup(useSelect().ctx, props, { role: "listbox" });
const List = (props) => renderPart("div", props, {}, { role: "presentation" });
const Backdrop = (props) => renderBackdrop(useSelect().ctx, props);
const Arrow = (props) => renderArrow(useSelect().ctx, props);
const ScrollUpArrow = () => null; // the popup scrolls itself
const ScrollDownArrow = () => null;

function Item(props) {
  const s = useSelect();
  const { value = null, label, disabled, nativeButton, onClick, children, ...rest } = props;
  const selected = s.isSelected(value);
  // the label the trigger shows: `label`, else the item's text (ItemText's children, or all of it)
  const text = label ?? textOf(children);
  const registered = useRef(null);
  useLayoutEffect(() => {
    if (registered.current !== text) { registered.current = text; s.register(value, text); }
  });
  const matches = s.filter?.matches(text);
  useLayoutEffect(() => matches ? s.registerVisible() : undefined, [matches, s.registerVisible]);
  const highlighted = s.ctx.open && selected && !disabled && !s.multiple && !s.filter;
  const ref = usePopupFocus(highlighted);
  if (matches === false) return null;
  return createElement(ItemContext.Provider, { value: { selected } }, renderPart("div", rest, { selected, disabled: !!disabled, highlighted }, {
    ref, tabIndex: -1, "data-highlighted": highlighted ? "" : undefined,
    role: "option",
    "aria-selected": selected,
    label: label || undefined,
    checked: selected,
    disabled: disabled || undefined,
    "data-selected": selected ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    children,
    onClick: withBaseUI((e) => {
      if (disabled) return;
      if (onClick) onClick(e);
      if (!e.baseUIHandlerPrevented) s.choose(value, e);
    }),
  }));
}

const ItemText = (props) => renderPart("span", props, {}, {});
function ItemIndicator(props) {
  const { selected } = useContext(ItemContext);
  const { keepMounted, ...rest } = props;
  if (!selected && !keepMounted) return null;
  return renderPart("span", rest, { selected }, { "aria-hidden": true });
}
const Group = (props) => renderGroup(props, {});
const GroupLabel = (props) => renderGroupLabel(props, {});
const Label = (props) => renderPart("label", props, {}, {});

export const { Select, SelectRoot, SelectTrigger, SelectValue, SelectIcon, SelectPortal, SelectPositioner, SelectPopup, SelectList,
  SelectBackdrop, SelectArrow, SelectScrollUpArrow, SelectScrollDownArrow, SelectItem, SelectItemText, SelectItemIndicator,
  SelectGroup, SelectGroupLabel, SelectSeparator, SelectLabel, SelectFilterProvider, SelectInput, SelectEmpty } = namespace("Select", {
  Root, Trigger, Value, Icon, Portal, Positioner, Popup, List, Backdrop, Arrow, ScrollUpArrow, ScrollDownArrow, Item, ItemText,
  ItemIndicator, Group, GroupLabel, Separator, Label, FilterProvider, Input, Empty,
});
