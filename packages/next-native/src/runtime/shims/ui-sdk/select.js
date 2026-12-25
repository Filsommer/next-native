// Select renders the app's list in a popup or sheet. UI SDK accepts items (data, with groups and
// separators) or the rendered items, `itemToValue` / `itemToLabel` / `isItemEqualToValue`, `multiple` (stays open,
// SelectValue joins the labels), `name` / `form` (hidden inputs for forms and Server Actions), `placeholder`.
// Searching (SelectInput), async options, SelectEmpty / SelectStatus / SelectSelectAll are not shimmed: a module using
// them keeps the real UI SDK as a web island.
import {
  Fragment, createContext, createElement, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { usePopupFocus } from "../base-ui/overlay.js";
import { SdkRoot, anchoredContent, createController, sdkArrow, sdkHandle, sdkTrigger, useSdkRoot } from "./overlay.js";
import { RequiredInput, useFieldControl } from "./controls-utils.js";
import { changeDetails, flag, group, groupLabel, named, part, textOf, useControlled, withBaseUI } from "./utils.js";

const SelectContext = createContext(null);
const ItemContext = createContext({ selected: false });
const NO_HANDLE = { $nnSubscribe: () => () => {}, $nnRoot: null };
/** A part's select: its Select's (context), or for a detached part (`<SelectTrigger controller>` outside the Select)
 *  the Select that renders with the same controller, once it has rendered (until then a closed, empty one). */
function useSelect(name, controller) {
  const s = useContext(SelectContext);
  const h = sdkHandle(controller, createSelectController) || NO_HANDLE;
  const root = useSyncExternalStore(h.$nnSubscribe, () => h.$nnRoot);
  if (s) return s;
  if (root && root.select) return root.select;
  if (h !== NO_HANDLE) return pendingSelect(h);
  throw new Error(`UI SDK: <${name}> must be used within <Select>`);
}
const pendingSelect = (h) => ({
  value: null, multiple: false, disabled: false, readOnly: false, required: false, placeholder: undefined, empty: true, items: undefined,
  ctx: h.$nnPending, labelOf: () => "", isSelected: () => false, choose() {}, set: () => false, register() {},
});

/** `items` data → value → item (groups flattened, separators skipped). */
function flatten(items, out = []) {
  for (const it of items || []) {
    if (it && typeof it === "object" && it.type === "group") flatten(it.items, out);
    else if (!(it && typeof it === "object" && it.type === "separator")) out.push(it);
  }
  return out;
}

function Select(props) {
  const { value, defaultValue, onValueChange, items, multiple = false, name: ownName, form, disabled: ownDisabled = false, readOnly = false,
    required = false,
    placeholder, itemToValue, itemToLabel, isItemEqualToValue, children, emptyItems, query, defaultQuery, onQueryChange, filter,
    status, onLoadMore, announcement, onHighlight, loop, virtualFocus, autoComplete, ...rest } = props;
  // in a Field: its name and disabled state; the trigger is the field's control (label, description, errors, invalid)
  const fc = useFieldControl({ required }, true);
  const name = ownName ?? (fc ? fc.name : undefined);
  const disabled = !!(ownDisabled || (fc && fc.disabled));
  const [current, setValue] = useControlled(value, defaultValue ?? (multiple ? [] : null), onValueChange);
  const ctx = useSdkRoot({ ...rest, onOpenChange: props.onOpenChange }, "select", { modal: true, create: createSelectController }, { keepMounted: true });
  const [rendered, setRendered] = useState(() => new Map()); // labels the items rendered
  const register = useCallback((v, label) => setRendered((m) => (m.get(v) === label ? m : new Map(m).set(v, label))), []);
  const toValue = useCallback((it) => (itemToValue ? itemToValue(it) : it && typeof it === "object" && "value" in it ? it.value : it), [itemToValue]);
  const equal = useCallback((a, b) => (isItemEqualToValue ? a != null && b != null && isItemEqualToValue(a, b) : Object.is(a, b)), [isItemEqualToValue]);
  const isSelected = useCallback((v) => (multiple ? Array.isArray(current) && current.some((c) => equal(c, v)) : equal(current, v)), [current, multiple, equal]);
  const data = useMemo(() => flatten(items), [items]);
  const labelOf = useCallback((v) => {
    if (v == null) return "";
    for (const it of data) {
      if (equal(toValue(it), v)) return itemToLabel ? itemToLabel(it) : it && typeof it === "object" ? String(it.label ?? it.value) : String(it);
    }
    for (const [k, l] of rendered) if (equal(k, v)) return l;
    return typeof v === "object" ? "" : String(v);
  }, [data, rendered, itemToLabel, toValue, equal]);
  const choose = useCallback((v, event) => {
    if (readOnly || disabled) return;
    // pressing the selected item of a single select only closes it (UI SDK: no onValueChange)
    if (multiple || !isSelected(v)) setValue(multiple ? (isSelected(v) ? current.filter((c) => !equal(c, v)) : [...(current || []), v]) : v, changeDetails("item-press", event));
    if (!multiple) ctx.setOpen(false, "item-press", event);
  }, [readOnly, disabled, multiple, isSelected, current, equal, setValue, ctx]);
  // a write from a controller (setValue / clear) or SelectClear: false when ignored, unchanged or canceled
  const set = (next, reason, event) => {
    if (readOnly || disabled) return false;
    const same = multiple ? Array.isArray(next) && Array.isArray(current) && next.length === current.length && next.every((v, i) => equal(v, current[i]))
      : next == null ? current == null : equal(current, next);
    return same ? false : setValue(next, changeDetails(reason, event));
  };
  const empty = multiple ? !(current && current.length) : current == null;
  const s = { value: current, multiple, disabled, readOnly, required, placeholder, choose, set, isSelected, labelOf, register, ctx, empty, items, toValue, fc };
  ctx.select = s; // detached parts and the controller read the select through the root its controller publishes
  const hidden = name != null && (multiple ? current || [] : current == null ? [""] : [current]).map((v, i) =>
    createElement("input", { key: i, type: "hidden", name, value: v == null ? "" : String(v), form }));
  return createElement(SelectContext.Provider, { value: s }, createElement(SdkRoot, { ctx }, children, hidden || null,
    required ? createElement(RequiredInput, { kind: "select", filled: !empty, disabled, form, field: fc ? fc.field : null }) : null));
}

function SelectTrigger(props) {
  const s = useSelect("SelectTrigger", props.controller);
  const detached = useContext(SelectContext) !== s;
  const trigger = sdkTrigger(s.ctx, "select-trigger", {
    role: "combobox",
    "aria-haspopup": "listbox",
    ...(s.fc ? s.fc.props(props) : props),
    disabled: !!(s.disabled || props.disabled),
    "aria-required": s.required || undefined,
    "data-placeholder": flag(s.empty),
    "data-readonly": flag(s.readOnly),
    "data-required": flag(s.required),
    "data-disabled": flag(s.disabled),
  }, { extraState: { readOnly: s.readOnly, required: s.required, placeholder: s.empty } });
  // a detached trigger's SelectValue reads the select it found
  return detached ? createElement(SelectContext.Provider, { value: s }, trigger) : trigger;
}

function SelectValue(props) {
  const s = useSelect("SelectValue");
  const { placeholder = s.placeholder, maxLabels, getMoreLabel, children, ...rest } = props;
  const values = s.multiple ? s.value || [] : s.value == null ? [] : [s.value];
  const labels = values.map((v) => textOf(s.labelOf(v)));
  const shown = maxLabels != null && labels.length > maxLabels
    ? [...labels.slice(0, maxLabels), getMoreLabel ? getMoreLabel(labels.length - maxLabels) : `+${labels.length - maxLabels}`] : labels;
  const state = { value: s.value, label: labels.join(", "), labels, placeholder: s.empty, open: s.ctx.open, multiple: s.multiple,
    presentation: s.ctx.presented === "sheet" ? "sheet" : "popover", items: s.items, status: "idle" };
  const content = typeof children === "function" ? children(state) : children !== undefined ? children
    : s.empty ? placeholder ?? null : shown.join(", ");
  return part("span", "select-value", { ...rest, children: content }, state, { "data-placeholder": flag(s.empty) });
}
const SelectValueIcon = () => null; // the chosen item's icon: UI SDK copies it in the DOM

function SelectContent(props) {
  const s = useSelect("SelectContent");
  const { alignItemWithTrigger, ...rest } = props;
  const ref = usePopupFocus(s.ctx.open && s.ctx.presented !== "sheet" && props.initialFocus == null);
  return anchoredContent(s.ctx, "select", rest, { role: "listbox", align: "start", presentation: "popover", own: { ref, "aria-multiselectable": s.multiple || undefined } });
}
/** The items' list; function children get UI SDK's list state (the data items, for rendering a virtualized list). */
function SelectList(props) {
  const s = useSelect("SelectList");
  const state = { open: s.ctx.open, presentation: s.ctx.presented === "sheet" ? "sheet" : "popover", multiple: s.multiple,
    items: s.items || [], status: "idle" };
  return part("div", "select-list", props, state, { role: "presentation" });
}

function SelectItem(props) {
  const s = useSelect("SelectItem");
  const { value = null, label, disabled, index, onClick, children, ...rest } = props;
  const selected = s.isSelected(value);
  const state = { selected, disabled: !!disabled, highlighted: false };
  const kids = typeof children === "function" ? children(state) : children;
  const text = label ?? textOf(kids);
  const registered = useRef(null);
  useLayoutEffect(() => { if (registered.current !== text) { registered.current = text; s.register(value, text); } });
  return createElement(ItemContext.Provider, { value: { selected } }, part("div", "select-item", rest, state, {
    role: "option",
    "aria-selected": selected,
    "aria-disabled": disabled || undefined,
    label: label || undefined,
    checked: selected,
    disabled: disabled || undefined,
    "data-selected": flag(selected),
    "data-disabled": flag(disabled),
    children: kids,
    onClick: withBaseUI((e) => {
      if (disabled) return;
      if (onClick) onClick(e);
      if (!e.baseUIHandlerPrevented && !e.defaultPrevented) s.choose(value, e);
    }),
  }));
}
const SelectItemText = (props) => part("span", "select-item-text", props, { segments: [], matched: false }, {});
function SelectItemIndicator(props) {
  const { selected } = useContext(ItemContext);
  const { keepMounted, ...rest } = props;
  if (!selected && !keepMounted) return null;
  return part("span", "select-item-indicator", rest, { selected }, { "aria-hidden": true, "data-selected": flag(selected) });
}
const SelectItemIcon = (props) => {
  const { mirror, ...rest } = props;
  return part("span", "select-item-icon", rest, { mirror: !!mirror }, { "aria-hidden": true, "data-mirror": flag(mirror) });
};
const SelectGroup = (props) => group("select-group", props, {}, {});
const SelectGroupLabel = (props) => groupLabel("select-group-label", props, { role: "presentation" });
const SelectSeparator = (props) => part("div", "select-separator", props, {}, { role: "separator" });
function SelectLabel(props) {
  const s = useSelect("SelectLabel");
  return part("label", "select-label", props, {}, { "data-disabled": flag(s.disabled), "data-readonly": flag(s.readOnly), "data-required": flag(s.required) });
}
const SelectArrow = (props) => sdkArrow(useSelect("SelectArrow").ctx, "select-arrow", props);
function SelectClear(props) {
  const s = useSelect("SelectClear");
  const { keepMounted, ...rest } = props;
  if (s.empty && !keepMounted) return null;
  return part("button", "select-clear", rest, { disabled: !!s.disabled }, {
    type: "button", "aria-label": "Clear", "data-disabled": flag(s.disabled),
    onClick: withBaseUI((e) => { if (!e.baseUIHandlerPrevented) s.set(s.multiple ? [] : null, "clear-press", e); }),
  });
}

/** `items` rendered as parts (UI SDK's SelectItems: strings, items, groups, separators; the label as the text). */
function SelectItems({ items }) {
  const render = (its) => its.map((it, i) => {
    if (typeof it === "string") return createElement(SelectItem, { key: i, value: it }, it);
    if (it.type === "separator") return createElement(SelectSeparator, { key: i });
    if (it.type === "group") return createElement(SelectGroup, { key: i }, it.label ? createElement(SelectGroupLabel, null, it.label) : null, render(it.items || []));
    return createElement(SelectItem, { key: i, value: it.value, label: it.label, disabled: it.disabled }, it.label);
  });
  return createElement(Fragment, null, render(items || []));
}

named({ Select, SelectTrigger, SelectValue, SelectValueIcon, SelectContent, SelectList, SelectItem, SelectItemText, SelectItemIndicator,
  SelectItemIcon, SelectGroup, SelectGroupLabel, SelectSeparator, SelectLabel, SelectArrow, SelectClear, SelectItems });
export { Select, SelectTrigger, SelectValue, SelectValueIcon, SelectContent, SelectList, SelectItem, SelectItemText, SelectItemIndicator,
  SelectItemIcon, SelectGroup, SelectGroupLabel, SelectSeparator, SelectLabel, SelectArrow, SelectClear, SelectItems };
/** `createSelectController()`: the popup controller with the select's value methods (`getValue`, `setValue`, `clear`;
 *  the search's `getQuery` / `setQuery` are inert: SelectInput is not shimmed). */
export function createSelectController() {
  const h = createController();
  const s = () => h.$nnRoot && h.$nnRoot.select;
  h.getValue = () => (s() ? s().value : null);
  h.setValue = (v, o = {}) => (s() ? s().set(v, o.reason || "imperative", o.event) : false);
  h.clear = (o = {}) => (s() ? s().set(s().multiple ? [] : null, o.reason || "imperative", o.event) : false);
  h.getQuery = () => "";
  h.setQuery = () => false;
  return h;
}
