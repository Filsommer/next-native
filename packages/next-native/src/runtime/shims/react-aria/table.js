// react-aria-components' Table as a plain <table> (SPEC §10.1): TableHeader's columns in one header row, TableBody's
// rows (static or `items` + a render function), TableFooter. Selection: a row press toggles its key with
// `selectionMode`; a `<Checkbox slot="selection">` in a Row follows and toggles the row, in the header it selects all
// (React Aria's useTableSelectionCheckbox / useTableSelectAllCheckbox); useTableOptions() is the table's selection
// options. Sorting: a Column with `allowsSorting` sets the sort descriptor. No column resizing, drag and drop or
// virtualization (the module stays on the real React Aria, a web island, when it imports those parts).
import { createContext, createElement, forwardRef, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_SLOT, Provider, domProps, element, keySet, mergeProps, on, useContextProps, useControlled, useId, usePress, useRenderProps } from "./utils.js";
import { renderItems } from "./collections.js";
import { CheckboxContext, CheckboxFieldContext } from "./controls.js";

export const TableContext = createContext(null);
export const TableStateContext = createContext(null);
export const TableColumnResizeStateContext = createContext(null);
const Internal = createContext(null);
const TableOptionsContext = createContext(null);

export const Table = forwardRef(function Table(props, ref) {
  [props, ref] = useContextProps(props, ref, TableContext);
  const selectionMode = props.selectionMode || "none";
  const [selected, setSelected] = useControlled(props.selectedKeys === undefined ? undefined : keySet(props.selectedKeys), keySet(props.defaultSelectedKeys), props.onSelectionChange);
  const sel = selected === "all" ? "all" : keySet(selected);
  const disabledKeys = keySet(props.disabledKeys);
  // the body's row keys (in render order), for "select all"
  const rowKeys = useRef(new Set());
  const [, setRowsVersion] = useState(0);
  const registerRow = useCallback((k) => {
    if (!rowKeys.current.has(k)) { rowKeys.current.add(k); setRowsVersion((v) => v + 1); }
    return () => { rowKeys.current.delete(k); setRowsVersion((v) => v + 1); };
  }, []);
  const toggle = (k) => {
    if (selectionMode === "none" || disabledKeys.has(k)) return;
    if (selectionMode === "single") {
      if (sel !== "all" && sel.has(k) && props.disallowEmptySelection) return;
      return setSelected(new Set(sel !== "all" && sel.has(k) ? [] : [k]));
    }
    // a row of an "all" selection: every other row stays selected
    const next = new Set(sel === "all" ? [...rowKeys.current] : sel);
    if (next.has(k)) next.delete(k); else next.add(k);
    setSelected(next);
  };
  const enabledRows = [...rowKeys.current].filter((k) => !disabledKeys.has(k));
  const allSelected = sel === "all" || (enabledRows.length > 0 && enabledRows.every((k) => sel.has(k)));
  const noneSelected = sel !== "all" && !enabledRows.some((k) => sel.has(k));
  // React Aria's toggleSelectAll: "all" (onSelectionChange("all")) or none
  const toggleAll = () => { if (selectionMode === "multiple") setSelected(allSelected ? new Set() : "all"); };
  const state = { selectionMode, isSelected: (k) => sel === "all" || sel.has(k), toggle, sortDescriptor: props.sortDescriptor, onSortChange: props.onSortChange,
    onRowAction: props.onRowAction, disabledKeys, registerRow, allSelected, noneSelected, toggleAll };
  const options = useMemo(() => ({ selectionMode, selectionBehavior: props.selectionBehavior || "toggle", disallowEmptySelection: !!props.disallowEmptySelection,
    allowsDragging: false }), [selectionMode, props.selectionBehavior, props.disallowEmptySelection]);
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-Table", values: { isDropTarget: false, isFocused: false, isFocusVisible: false, state } });
  return element("table", {
    ...mergeProps(domProps(props), renderProps), ref, role: "grid", "aria-multiselectable": selectionMode === "multiple" || undefined,
    slot: props.slot || undefined,
  }, props.render, null, createElement(Provider, { values: [[Internal, state], [TableStateContext, state], [TableOptionsContext, options]] },
    renderProps.children));
});

export const TableHeader = forwardRef(function TableHeader(props, ref) {
  const state = useContext(Internal) || {};
  const renderProps = useRenderProps({ ...props, children: null, defaultClassName: "react-aria-TableHeader", values: { isHovered: false } });
  // the header row's `<Checkbox slot="selection">`: select all (React Aria's useTableSelectAllCheckbox)
  const multiple = state.selectionMode === "multiple";
  const selectAll = { isSelected: !!state.allSelected, isIndeterminate: multiple && !state.allSelected && !state.noneSelected,
    isDisabled: !multiple, "aria-label": multiple ? "Select All" : "Select", onChange: () => state.toggleAll && state.toggleAll() };
  const slots = { slots: { selection: selectAll } };
  return element("thead", { ...mergeProps(domProps(props), renderProps), ref }, props.render, null,
    createElement("tr", { role: "row" }, createElement(Provider, { values: [[CheckboxContext, slots], [CheckboxFieldContext, slots]] },
      renderItems(props.columns, props.children))));
});

export const Column = forwardRef(function Column(props, ref) {
  const state = useContext(Internal) || {};
  const auto = useId();
  const id = props.id ?? auto;
  const sort = state.sortDescriptor && state.sortDescriptor.column === id ? state.sortDescriptor.direction : undefined;
  const { pressProps, isPressed } = usePress({ isDisabled: !props.allowsSorting, onPress: () => {
    if (state.onSortChange) state.onSortChange({ column: id, direction: sort === "ascending" ? "descending" : "ascending" });
  } });
  const values = { allowsSorting: !!props.allowsSorting, sortDirection: sort, isResizing: false, isHovered: false, isFocused: false, isFocusVisible: false,
    startResize: () => {}, isPressed };
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-Column", values });
  const dp = domProps(props);
  delete dp.id;
  return element("th", {
    ...mergeProps(dp, renderProps, props.allowsSorting ? pressProps : null), ref, role: "columnheader", colSpan: props.colSpan,
    "aria-sort": sort, "data-pressed": on(isPressed), "data-allows-sorting": on(props.allowsSorting), "data-sort-direction": sort,
  }, props.render, values);
});

export const TableBody = forwardRef(function TableBody(props, ref) {
  const children = renderItems(props.items, props.children);
  const isEmpty = !children || (Array.isArray(children) && children.length === 0);
  const values = { isEmpty, isDropTarget: false };
  const renderProps = useRenderProps({ ...props, children: null, defaultClassName: "react-aria-TableBody", values });
  return element("tbody", { ...mergeProps(domProps(props), renderProps), ref, "data-empty": on(isEmpty) }, props.render, null,
    isEmpty && props.renderEmptyState ? createElement("tr", { role: "row" }, createElement("td", { role: "rowheader", colSpan: 999 }, props.renderEmptyState(values))) : children);
});

export const TableFooter = forwardRef(function TableFooter(props, ref) {
  const renderProps = useRenderProps({ ...props, children: null, defaultClassName: "react-aria-TableFooter", values: {} });
  return element("tfoot", { ...mergeProps(domProps(props), renderProps), ref }, props.render, null, renderItems(props.items, props.children));
});

export const Row = forwardRef(function Row(props, ref) {
  const state = useContext(Internal) || {};
  const auto = useId();
  const id = props.id ?? auto;
  const isSelected = state.isSelected ? state.isSelected(id) : false;
  const isDisabled = !!(state.disabledKeys && state.disabledKeys.has(id));
  const register = state.registerRow;
  useLayoutEffect(() => (register ? register(id) : undefined), [register, id]);
  const pressable = state.selectionMode && state.selectionMode !== "none" || !!state.onRowAction || !!props.onAction;
  const { pressProps, isPressed } = usePress({ isDisabled: isDisabled || !pressable, onPress: () => {
    if (props.onAction) props.onAction();
    else if (state.onRowAction) state.onRowAction(id);
    if (state.toggle) state.toggle(id);
  } });
  const values = { isSelected, isDisabled, isPressed, isHovered: false, isFocused: false, isFocusVisible: false, selectionMode: state.selectionMode || "none",
    selectionBehavior: "toggle", allowsDragging: false, isDragging: false, isDropTarget: false, id };
  const children = renderItems(props.columns, props.children);
  const renderProps = useRenderProps({ ...props, id: undefined, children, defaultClassName: "react-aria-Row", values });
  // the row's `<Checkbox slot="selection">` follows and toggles its selection (React Aria's useTableSelectionCheckbox)
  const checkbox = { isSelected, isDisabled: isDisabled || state.selectionMode === "none", "aria-label": "Select",
    onChange: () => state.toggle && state.toggle(id) };
  const slots = { slots: { [DEFAULT_SLOT]: {}, selection: checkbox } };
  const dp = domProps(props);
  delete dp.id;
  return element("tr", {
    ...mergeProps(dp, renderProps, pressable ? pressProps : null), ref, role: "row", "aria-selected": state.selectionMode !== "none" ? isSelected : undefined,
    "data-selected": on(isSelected), "data-disabled": on(isDisabled), "data-pressed": on(isPressed),
    "data-selection-mode": state.selectionMode && state.selectionMode !== "none" ? state.selectionMode : undefined,
  }, props.render, values, createElement(Provider, { values: [[CheckboxContext, slots], [CheckboxFieldContext, slots]] }, renderProps.children));
});

export const Cell = forwardRef(function Cell(props, ref) {
  const values = { isPressed: false, isFocused: false, isFocusVisible: false, isHovered: false };
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-Cell", values });
  const dp = domProps(props);
  delete dp.id;
  return element("td", { ...mergeProps(dp, renderProps), ref, role: "gridcell", colSpan: props.colSpan }, props.render, values);
});

export function ResizableTableContainer(props) {
  return createElement("div", { ...domProps(props), className: props.className, style: props.style }, props.children);
}
const NO_OPTIONS = { selectionBehavior: "toggle", selectionMode: "none", disallowEmptySelection: false, allowsDragging: false };
/** The table's selection options (inside a Table: React Aria's TableOptionsContext). */
export const useTableOptions = () => useContext(TableOptionsContext) || NO_OPTIONS;
