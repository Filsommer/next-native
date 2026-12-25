// react-aria-components' collection components without React Aria's collection builder (which renders the items a
// second time into a hidden DOM through createPortal; SPEC §10.1): ListBox, Menu, Select, ComboBox, Autocomplete,
// TagGroup. The items render once, in place; each registers its key, text and section with its collection (a layout
// effect), which gives Select / ComboBox the selected item's content, filters (ComboBox, Autocomplete) and empty states.
// Keys: an item's `id` (React Aria's), else a generated one; `items` + a render function render one child per item
// (its `id` / `key`).
import { Fragment, createContext, createElement, forwardRef, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePopupFocus } from "../base-ui/overlay.js";
import { useFilter } from "react-aria/useFilter";
import { useMenuTriggerState } from "react-stately/useMenuTriggerState";
import {
  DEFAULT_SLOT, PressResponder, Provider, domProps, element, keySet, mergeProps, mergeRefs, on, textOf, useContextProps, useControlled, useFocusRing,
  useId, useOverlayTriggerState, usePress, useRenderProps,
} from "./utils.js";
import {
  ButtonContext, FieldErrorContext, FieldInputContext, GroupContext, HeaderContext, InputContext, LabelContext, SeparatorContext, TextContext,
  useFieldValidation,
} from "./controls.js";
import { OverlayTriggerStateContext, PopoverContext, RootMenuTriggerStateContext, useOverlayId } from "./overlays.js";

export const ListBoxContext = createContext(null);
export const ListStateContext = createContext(null);
export const MenuContext = createContext({});
export const MenuStateContext = createContext(null);
export const SelectContext = createContext(null);
export const SelectStateContext = createContext(null);
export const SelectValueContext = createContext(null);
export const ComboBoxContext = createContext(null);
export const ComboBoxStateContext = createContext(null);
export const ComboBoxValueContext = createContext(null);
export const AutocompleteContext = createContext(null);
export const AutocompleteStateContext = createContext(null);
export const TagGroupContext = createContext(null);
export const TagListContext = createContext(null);
export const SectionContext = createContext(null);
export { RootMenuTriggerStateContext };

// the collection an item is in: its selection, its registry and its filter
const CollectionContext = createContext(null);

/** `<Collection items>{(item) => …}</Collection>` and collection roots' `items`: one child per item, keyed by its id. */
export function renderItems(items, children, dependencies) {
  // `items` need a render function; static children stay as they are (React Aria's Collection)
  if (!items || typeof children !== "function") return children;
  const out = [];
  let i = 0;
  for (const item of items) {
    let el = typeof children === "function" ? children(item) : null;
    if (el && el.props) {
      const key = el.props.id ?? item.id ?? item.key ?? el.key ?? i;
      el = { ...el, key: String(key), props: el.props.id == null && (item.id != null || item.key != null) ? { ...el.props, id: item.id ?? item.key } : el.props };
    }
    if (el) out.push(el);
    i++;
  }
  return out;
}
export function Collection({ items, children, dependencies }) {
  return createElement(Fragment, null, renderItems(items, children, dependencies));
}

/** The registry of a collection: key → {textValue, rendered, section, value, order}; re-renders its owner when it changes. */
function useRegistry() {
  const [version, setVersion] = useState(0);
  const map = useRef(new Map());
  const order = useRef(0);
  const register = useCallback((key, info) => {
    const prev = map.current.get(key);
    // an item's content (`rendered`, a new element each render) updates in place: only what selects, filters and
    // orders the items re-renders the collection (else every render of an item would render it again: an update loop)
    if (prev && prev.textValue === info.textValue && prev.section === info.section && prev.value === info.value && prev.kind === info.kind) {
      prev.rendered = info.rendered;
      return;
    }
    map.current.set(key, { ...info, order: prev ? prev.order : order.current++ });
    setVersion((v) => v + 1);
  }, []);
  const unregister = useCallback((key) => { if (map.current.delete(key)) setVersion((v) => v + 1); }, []);
  return useMemo(() => ({ map: map.current, register, unregister, version }), [version, register, unregister]);
}

/** Selection: `selectionMode` none / single / multiple, `selectedKeys` / `defaultSelectedKeys` / `onSelectionChange`. */
function useSelection(props, { defaultMode = "none" } = {}) {
  const selectionMode = props.selectionMode || defaultMode;
  const [selected, setSelected] = useControlled(props.selectedKeys === undefined ? undefined : keySet(props.selectedKeys),
    keySet(props.defaultSelectedKeys), props.onSelectionChange);
  const disabledKeys = useMemo(() => keySet(props.disabledKeys), [props.disabledKeys]);
  const sel = selected === "all" ? "all" : selected instanceof Set ? selected : keySet(selected);
  const isSelected = (k) => sel === "all" || sel.has(k);
  const toggle = (k) => {
    if (selectionMode === "none" || disabledKeys.has(k)) return;
    if (selectionMode === "single") {
      if (sel !== "all" && sel.has(k) && props.disallowEmptySelection) return;
      setSelected(new Set(sel !== "all" && sel.has(k) ? [] : [k]));
    } else {
      const next = new Set(sel === "all" ? [] : sel);
      if (next.has(k)) next.delete(k); else next.add(k);
      setSelected(next);
    }
  };
  return { selectionMode, selectedKeys: sel, isSelected, toggle, disabledKeys, setSelectedKeys: (v) => setSelected(keySet(v)) };
}

/** An item of a collection: its key, registration, visibility (the filter) and selection. */
function useItem(props, kind) {
  const c = useContext(CollectionContext);
  const auto = useId();
  const key = props.id ?? auto;
  const section = useContext(SectionContext);
  const textValue = props.textValue ?? (typeof props.children === "string" ? props.children : textOf(typeof props.children === "function" ? null : props.children));
  useLayoutEffect(() => { if (c) c.registry.register(key, { textValue, rendered: props.children, section, value: props.value, kind }); });
  // (the registry's callbacks are stable; the collection object is new each render)
  const unregister = c ? c.registry.unregister : null;
  useLayoutEffect(() => () => { if (unregister) unregister(key); }, [unregister, key]);
  const visible = !c || !c.filter || c.filter(textValue, key);
  const labelId = useId(), descriptionId = useId();
  const textSlots = useMemo(() => ({ slots: { [DEFAULT_SLOT]: {}, label: { id: labelId }, description: { id: descriptionId } } }), [labelId, descriptionId]);
  return { c, key, textValue, visible, section, textSlots };
}

/** A collection root's context value. */
function useCollection(selection, extra) {
  const registry = useRegistry();
  return { registry, ...selection, ...extra };
}

/** The visible items of a collection, in render order. */
const visibleItems = (c) => [...c.registry.map].filter(([k, i]) => i.kind !== "section" && (!c.filter || c.filter(i.textValue, k))).sort((a, b) => a[1].order - b[1].order);

// ---- ListBox ----

export const ListBox = forwardRef(function ListBox(props, ref) {
  [props, ref] = useContextProps(props, ref, ListBoxContext);
  const parent = useContext(ListStateContext); // a Select / ComboBox hands its collection
  const ownSelection = useSelection(props);
  const own = useCollection(ownSelection, { kind: "listbox", onAction: props.onAction });
  const c = parent || own;
  const { focusProps, isFocused, isFocusVisible } = useFocusRing({ within: true });
  const items = visibleItems(c);
  const isEmpty = c.registry.map.size > 0 ? items.length === 0 : !hasChildren(props);
  const orientation = props.orientation || "vertical";
  const values = { isDropTarget: false, isEmpty, isFocused, isFocusVisible, layout: props.layout || "stack", state: c };
  const renderProps = useRenderProps({ className: props.className, style: props.style, defaultClassName: "react-aria-ListBox", values });
  const children = renderItems(props.items, props.children);
  const empty = isEmpty && props.renderEmptyState ? createElement("div", { role: "option", style: { display: "contents" } }, props.renderEmptyState(values)) : null;
  return element("div", {
    ...mergeProps(domProps(props), renderProps, focusProps),
    ref,
    role: "listbox",
    "aria-multiselectable": c.selectionMode === "multiple" || undefined,
    slot: props.slot || undefined,
    "data-empty": on(isEmpty), "data-focused": on(isFocused), "data-focus-visible": on(isFocusVisible),
    "data-layout": props.layout || "stack", "data-orientation": orientation,
  }, props.render, values, createElement(CollectionContext.Provider, { value: c },
    createElement(SeparatorContext.Provider, { value: { elementType: "div" } }, children), empty));
});
const hasChildren = (p) => (p.items ? [...p.items].length > 0 : p.children != null && (!Array.isArray(p.children) || p.children.length > 0));

export const ListBoxItem = forwardRef(function ListBoxItem(props, ref) {
  const it = useItem(props, "option");
  const c = it.c || {};
  const isDisabled = !!(props.isDisabled || (c.disabledKeys && c.disabledKeys.has(it.key)));
  const isSelected = c.isSelected ? c.isSelected(it.key) : false;
  const { pressProps, isPressed } = usePress({ isDisabled, onPress: (e) => {
    if (props.onAction) props.onAction();
    if (c.selectionMode && c.selectionMode !== "none") c.toggle(it.key);
    else if (c.onAction) c.onAction(it.key);
    if (c.onItemChosen) c.onItemChosen(it.key);
    if (props.onPress) props.onPress(e);
  } }, { readsPressed: typeof props.className === "function" || typeof props.children === "function" });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const focusRef = usePopupFocus(c.focusSelected && it.visible && isSelected && !isDisabled);
  const itemRef = useMemo(() => mergeRefs(ref, focusRef), [ref, focusRef]);
  if (!it.visible) return null;
  const selectionMode = c.selectionMode || "none";
  const values = { isSelected, isDisabled, isHovered: false, isFocused, isFocusVisible, isPressed, selectionMode, selectionBehavior: "toggle",
    allowsDragging: false, isDragging: false, isDropTarget: false };
  const renderProps = useRenderProps({ ...props, id: undefined, children: props.children, defaultClassName: "react-aria-ListBoxItem", values });
  const dp = domProps(props, { events: false });
  delete dp.id;
  if (c.kind === "select" && !isDisabled) dp.tabIndex ??= -1;
  const tag = props.href ? "a" : "div";
  return element(tag, {
    ...mergeProps(dp, renderProps, focusProps, pressProps),
    ref: itemRef,
    href: props.href,
    role: "option",
    "aria-selected": selectionMode !== "none" ? isSelected : undefined,
    "aria-disabled": isDisabled || undefined,
    checked: c.native ? isSelected : undefined,
    label: c.native ? it.textValue : undefined,
    disabled: c.native && isDisabled ? true : undefined,
    "data-selected": on(isSelected), "data-disabled": on(isDisabled), "data-focused": on(isFocused),
    "data-focus-visible": on(isFocusVisible), "data-pressed": on(isPressed),
    "data-selection-mode": selectionMode === "none" ? undefined : selectionMode,
  }, props.render, values, itemText(it, renderProps.children));
});

/** An item's own Text slots (`<Text slot="label">` / `slot="description"`), as React Aria's ListBoxItem and MenuItem
 *  provide them: a Select's or Dialog's TextContext (description / errorMessage slots) does not reach its items. */
function itemText(it, children) {
  return createElement(TextContext.Provider, { value: it.textSlots }, children);
}

/** ListBoxSection / MenuSection / Section: a <section> with its items; hidden when a filter leaves none of them. */
function makeSection(defaultClassName) {
  return forwardRef(function Section(props, ref) {
    const c = useContext(CollectionContext);
    const id = useId(props.id);
    const items = renderItems(props.items, props.children);
    const hidden = c && c.filter && c.registry.map.size > 0
      && ![...c.registry.map].some(([k, i]) => i.section === id && c.filter(i.textValue, k));
    const anyRegistered = c && [...c.registry.map.values()].some((i) => i.section === id);
    const style = hidden && anyRegistered ? { ...props.style, display: "none" } : props.style;
    return createElement("section", {
      ...domProps(props), ref, className: props.className || defaultClassName, style, "data-rac": "",
      role: "group",
    }, createElement(SectionContext.Provider, { value: id },
      createElement(HeaderContext.Provider, { value: { role: "presentation" } }, items)));
  });
}
export const ListBoxSection = makeSection("react-aria-ListBoxSection");
export const MenuSection = makeSection("react-aria-MenuSection");
export const Section = makeSection("react-aria-Section");

// ---- Menu ----

export function MenuTrigger(props) {
  const state = useMenuTriggerState(props);
  const id = useOverlayId();
  const triggerId = useId();
  const contextMenu = props.trigger === "contextMenu";
  return createElement(Provider, { values: [
    [MenuContext, { "aria-labelledby": triggerId }],
    [OverlayTriggerStateContext, state],
    [RootMenuTriggerStateContext, state],
    [PopoverContext, { trigger: "MenuTrigger", overlayId: id, placement: "bottom start", offset: contextMenu ? 0 : undefined, contextMenu }],
  ] }, createElement(PressResponder, contextMenu
    ? { id: triggerId, $nnTrigger: id, $nnPart: "trigger" }
    : { id: triggerId, onPress: () => state.toggle(), isPressed: state.isOpen, "aria-haspopup": "true", "aria-expanded": state.isOpen, $nnTrigger: id },
  props.children));
}

const MenuItemContext = createContext(null);

export const Menu = forwardRef(function Menu(props, ref) {
  [props, ref] = useContextProps(props, ref, MenuContext);
  const trigger = useContext(OverlayTriggerStateContext);
  const auto = useContext(AutocompleteStateContext);
  const selection = useSelection(props);
  const c = useCollection(selection, {
    kind: "menu", native: true, onAction: props.onAction, close: props.onClose || (trigger && (() => trigger.close())),
    filter: auto && auto.filter ? auto.filter : props.filter ? (text, key) => props.filter(text, { key, textValue: text }) : null,
    shouldCloseOnSelect: props.shouldCloseOnSelect,
  });
  const isEmpty = c.registry.map.size > 0 ? visibleItems(c).length === 0 : !hasChildren(props);
  const values = { isEmpty };
  const renderProps = useRenderProps({ className: props.className, style: props.style, defaultClassName: "react-aria-Menu", values });
  const children = renderItems(props.items, props.children);
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    ref, role: "menu", slot: props.slot || undefined, "data-empty": on(isEmpty),
  }, props.render, values, createElement(CollectionContext.Provider, { value: c },
    createElement(SeparatorContext.Provider, { value: { elementType: "div" } },
      createElement(MenuStateContext.Provider, { value: c }, children)),
    isEmpty && props.renderEmptyState ? createElement("div", { role: "menuitem", style: { display: "contents" } }, props.renderEmptyState()) : null));
});

export const MenuItem = forwardRef(function MenuItem(props, ref) {
  const sub = useContext(MenuItemContext); // a SubmenuTrigger's first child
  const p = sub ? mergeProps(sub, props) : props;
  const it = useItem(p, "menuitem");
  const c = it.c || {};
  const isDisabled = !!(p.isDisabled || (c.disabledKeys && c.disabledKeys.has(it.key)));
  const isSelected = c.isSelected ? c.isSelected(it.key) : false;
  const selectionMode = c.selectionMode || "none";
  const hasSubmenu = !!sub;
  const { pressProps, isPressed } = usePress({ isDisabled, onPress: (e) => {
    if (hasSubmenu) { sub.onOpen(); return; }
    if (p.onAction) p.onAction();
    if (selectionMode !== "none") c.toggle(it.key);
    if (c.onAction) c.onAction(it.key);
    const closes = p.shouldCloseOnSelect ?? c.shouldCloseOnSelect ?? selectionMode !== "multiple";
    if (closes) { for (let m = c; m; m = m.parentMenu) if (m.close) m.close(); if (c.closeAll) c.closeAll(); }
    if (p.onPress) p.onPress(e);
  } }, { readsPressed: typeof p.className === "function" || typeof p.children === "function" });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  if (!it.visible) return null;
  const values = { isSelected, isDisabled, isHovered: false, isFocused, isFocusVisible, isPressed, selectionMode, selectionBehavior: "toggle",
    hasSubmenu, isOpen: hasSubmenu && sub.isOpen };
  const renderProps = useRenderProps({ ...p, id: undefined, defaultClassName: "react-aria-MenuItem", values });
  const dp = domProps(p, { events: false });
  delete dp.id;
  const role = selectionMode === "single" ? "menuitemradio" : selectionMode === "multiple" ? "menuitemcheckbox" : "menuitem";
  return element(p.href ? "a" : "div", {
    ...mergeProps(dp, renderProps, focusProps, pressProps),
    ref,
    href: p.href, target: p.target,
    role,
    "aria-checked": selectionMode !== "none" ? isSelected : undefined,
    "aria-disabled": isDisabled || undefined,
    "aria-haspopup": hasSubmenu ? "menu" : undefined,
    "aria-expanded": hasSubmenu ? String(!!sub.isOpen) : undefined,
    $nnTrigger: hasSubmenu ? sub.overlayId : undefined,
    label: it.textValue || undefined,
    checked: selectionMode !== "none" ? isSelected : undefined,
    disabled: isDisabled || undefined,
    "data-disabled": on(isDisabled), "data-focused": on(isFocused), "data-focus-visible": on(isFocusVisible),
    "data-pressed": on(isPressed), "data-selected": on(isSelected),
    "data-selection-mode": selectionMode === "none" ? undefined : selectionMode,
    "data-has-submenu": on(hasSubmenu), "data-open": on(hasSubmenu && sub.isOpen),
  }, p.render, values, itemText(it, renderProps.children));
});

/** SubmenuTrigger: its first child (a MenuItem) opens its second (a Popover with a Menu) beside it. */
export function SubmenuTrigger(props) {
  const parentMenu = useContext(MenuStateContext);
  const state = useOverlayTriggerState({});
  const id = useOverlayId();
  const [item, popover] = Array.isArray(props.children) ? props.children : [props.children, null];
  return createElement(Fragment, null,
    createElement(MenuItemContext.Provider, { value: { onOpen: () => state.open(), isOpen: state.isOpen, overlayId: id } }, item),
    createElement(Provider, { values: [
      [OverlayTriggerStateContext, state],
      [PopoverContext, { trigger: "SubmenuTrigger", overlayId: id, placement: "end top" }],
      [MenuContext, { onClose: () => { state.close(); if (parentMenu && parentMenu.close) parentMenu.close(); } }],
    ] }, popover));
}

// ---- Select ----

export const Select = forwardRef(function Select(props, ref) {
  [props, ref] = useContextProps(props, ref, SelectContext);
  const { isDisabled = false, isRequired = false } = props;
  const multiple = props.selectionMode === "multiple";
  // React Aria 1.22: `value` / `defaultValue` / `onChange` (selectedKey / defaultSelectedKey / onSelectionChange still work)
  const valueProp = props.value !== undefined ? props.value : props.selectedKey;
  const defaultValue = props.defaultValue !== undefined ? props.defaultValue : props.defaultSelectedKey ?? (multiple ? [] : null);
  const [value, setValueRaw] = useControlled(valueProp, defaultValue, (v) => { if (props.onChange) props.onChange(v); if (props.onSelectionChange) props.onSelectionChange(v); });
  const open = useOverlayTriggerState(props);
  // isInvalid, the Form's server errors for its name, validate() with validationBehavior="aria" (no native input: a
  // submit does not check isRequired / validate() under the default "native" behavior, LIMITS)
  const validation = useFieldValidation(props, value);
  const isInvalid = validation.display.isInvalid;
  const selectedSet = useMemo(() => new Set(multiple ? (value || []) : value == null ? [] : [value]), [value, multiple]);
  const choose = (key) => {
    if (multiple) setValueRaw(selectedSet.has(key) ? [...selectedSet].filter((k) => k !== key) : [...selectedSet, key]);
    else { setValueRaw(key); open.close(); }
  };
  const c = useCollection({ selectionMode: multiple ? "multiple" : "single", selectedKeys: selectedSet, isSelected: (k) => selectedSet.has(k),
    toggle: choose, disabledKeys: keySet(props.disabledKeys) }, { kind: "select", native: true, focusSelected: open.isOpen && !multiple });
  const selectedItems = [...selectedSet].map((k) => c.registry.map.get(k)).filter(Boolean);
  const state = {
    ...open, isFocused: false, value, setValue: setValueRaw, selectedKey: multiple ? null : value, setSelectedKey: setValueRaw,
    selectedItems: selectedItems.map((i) => ({ ...i, props: { children: i.rendered } })), selectionManager: { selectionMode: c.selectionMode },
    collection: c.registry, disabledKeys: c.disabledKeys,
  };
  const triggerId = useId(), labelId = useId(), valueId = useId(), overlayId = useOverlayId(), descId = useId(), errorId = useId();
  const values = { isOpen: open.isOpen, isFocused: false, isFocusVisible: false, isDisabled, isInvalid, isRequired };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-Select" });
  const dp = domProps(props, { events: false });
  delete dp.id;
  const hidden = props.name != null ? [...selectedSet].map((k, i) => createElement("input", { key: i, type: "hidden", name: props.name, value: String(k), form: props.form })) : null;
  return element("div", {
    ...mergeProps(dp, renderProps),
    ref, slot: props.slot || undefined,
    "data-open": on(open.isOpen), "data-disabled": on(isDisabled), "data-invalid": on(isInvalid), "data-required": on(isRequired),
  }, props.render, values, createElement(Provider, { values: [
    [SelectStateContext, state],
    [SelectValueContext, { id: valueId, placeholder: props.placeholder }],
    [LabelContext, { id: labelId, elementType: "span" }],
    [ButtonContext, { id: triggerId, onPress: () => open.toggle(), isPressed: open.isOpen, isDisabled, "aria-haspopup": "listbox",
      "aria-expanded": open.isOpen, "aria-labelledby": [valueId, labelId].join(" "), $nnTrigger: overlayId }],
    [OverlayTriggerStateContext, open],
    [PopoverContext, { trigger: "Select", overlayId, placement: "bottom start" }],
    [ListStateContext, c],
    [ListBoxContext, { "aria-labelledby": labelId }],
    [TextContext, { slots: { description: { id: descId }, errorMessage: { id: errorId } } }],
    [FieldErrorContext, validation.display],
  ] }, renderProps.children, hidden));
});

export const SelectValue = forwardRef(function SelectValue(props, ref) {
  [props, ref] = useContextProps(props, ref, SelectValueContext);
  const state = useContext(SelectStateContext);
  const items = state ? state.selectedItems : [];
  const multiple = state && state.selectionManager.selectionMode === "multiple";
  const texts = items.map((i) => i.textValue);
  const selectedText = multiple ? listFormat(texts) : texts[0] ?? "";
  const rendered = items.map((i) => (typeof i.rendered === "function"
    ? i.rendered({ isHovered: false, isPressed: false, isSelected: false, isFocused: false, isFocusVisible: false, isDisabled: false, selectionMode: "single", selectionBehavior: "toggle" })
    : i.rendered));
  const defaultChildren = items.length === 0 ? (props.placeholder ?? "Select an item") : multiple ? selectedText : rendered[0];
  const values = { selectedItem: items[0] ? items[0].value ?? null : null, selectedItems: items.map((i) => i.value ?? null), selectedText,
    isPlaceholder: items.length === 0, state };
  const { placeholder, ...rest } = props;
  const renderProps = useRenderProps({ ...rest, defaultChildren, defaultClassName: "react-aria-SelectValue", values });
  return element("span", {
    ...mergeProps(domProps(rest), renderProps), ref, "data-placeholder": on(items.length === 0),
  }, props.render, values, createElement(TextContext.Provider, { value: undefined }, renderProps.children));
});

function listFormat(texts) {
  try { return new Intl.ListFormat(undefined, { type: "conjunction" }).format(texts); } catch { return texts.join(", "); }
}

// ---- ComboBox ----

export const ComboBox = forwardRef(function ComboBox(props, ref) {
  [props, ref] = useContextProps(props, ref, ComboBoxContext);
  const { isDisabled = false, isRequired = false, isReadOnly = false } = props;
  const multiple = props.selectionMode === "multiple";
  const valueProp = props.value !== undefined ? props.value : props.selectedKey;
  const defaultValue = props.defaultValue !== undefined ? props.defaultValue : props.defaultSelectedKey ?? (multiple ? [] : null);
  const [value, setValue] = useControlled(valueProp, defaultValue, (v) => { if (props.onChange) props.onChange(v); if (props.onSelectionChange) props.onSelectionChange(v); });
  const [inputValue, setInputValue] = useControlled(props.inputValue, props.defaultInputValue ?? "", props.onInputChange);
  const [filtering, setFiltering] = useState(false); // the user typed since the menu opened (else every item shows)
  const validation = useFieldValidation(props, value);
  const isInvalid = validation.display.isInvalid;
  const open = useOverlayTriggerState({ onOpenChange: props.onOpenChange });
  const { contains } = useFilter({ sensitivity: "base" });
  const selectedSet = useMemo(() => new Set(multiple ? (value || []) : value == null ? [] : [value]), [value, multiple]);
  const filterFn = props.defaultFilter || contains;
  // React Aria filters the items itself only when the app does not give `items` (static children or `defaultItems`):
  // controlled `items` are the app's own filtering (fuzzy, a server search) and all of them show
  const c = useCollection({ selectionMode: multiple ? "multiple" : "single", selectedKeys: selectedSet, isSelected: (k) => selectedSet.has(k),
    toggle: (k) => choose(k), disabledKeys: keySet(props.disabledKeys) }, {
    kind: "combobox", filter: filtering && props.items == null ? (text) => filterFn(text || "", inputValue) : null,
  });
  const textOfKey = (k) => { const i = c.registry.map.get(k); return i ? i.textValue : ""; };
  const choose = (key) => {
    if (multiple) {
      setValue(selectedSet.has(key) ? [...selectedSet].filter((k) => k !== key) : [...selectedSet, key]);
      setInputValue("");
      setFiltering(false);
    } else {
      setValue(key);
      setInputValue(textOfKey(key));
      setFiltering(false);
      open.close();
    }
  };
  // a value set from outside (or the initial one) shows its text in the input (single selection)
  const shown = useRef(undefined);
  useLayoutEffect(() => {
    if (multiple || props.inputValue !== undefined) return;
    const t = value == null ? null : textOfKey(value);
    if (value !== shown.current && (value == null || t)) { shown.current = value; if (value != null) setInputValue(t); }
  });
  const onInput = (text) => {
    setInputValue(text);
    setFiltering(true);
    if (!multiple && text === "" && !props.allowsCustomValue) setValue(null);
    if (props.menuTrigger !== "manual" && !open.isOpen) open.open();
  };
  const state = {
    ...open, inputValue, setInputValue, value, setValue: (v) => { setValue(v); if (!multiple) setInputValue(v == null ? "" : textOfKey(v)); },
    selectedKey: multiple ? null : value, setSelectedKey: setValue, selectedItems: [...selectedSet].map((k) => c.registry.map.get(k)).filter(Boolean),
    selectionManager: { selectionMode: c.selectionMode }, collection: c.registry,
  };
  const inputId = useId(), labelId = useId(), overlayId = useOverlayId(), descId = useId(), errorId = useId();
  const values = { isOpen: open.isOpen, isDisabled, isInvalid, isRequired, isReadOnly };
  const renderProps = useRenderProps({ ...props, values, defaultClassName: "react-aria-ComboBox" });
  const dp = domProps(props, { events: false });
  delete dp.id;
  const anyVisible = visibleItems(c).length > 0;
  const empty = !anyVisible && c.registry.map.size > 0 && filtering;
  const hidden = props.name != null ? [...selectedSet].map((k, i) => createElement("input", { key: i, type: "hidden", name: props.name, value: String(k), form: props.form })) : null;
  return element("div", {
    ...mergeProps(dp, renderProps),
    ref, slot: props.slot || undefined,
    "data-focused": undefined, "data-open": on(open.isOpen), "data-disabled": on(isDisabled), "data-invalid": on(isInvalid), "data-required": on(isRequired),
  }, props.render, values, createElement(Provider, { values: [
    [ComboBoxStateContext, state],
    [LabelContext, { id: labelId, htmlFor: inputId }],
    [ButtonContext, { onPress: () => { setFiltering(false); open.toggle(); }, isPressed: open.isOpen, isDisabled: isDisabled || isReadOnly,
      "aria-haspopup": "listbox", "aria-expanded": open.isOpen, "aria-label": "Show suggestions", tabIndex: -1, preventFocusOnPress: true }],
    [InputContext, {
      id: inputId, role: "combobox", value: inputValue, disabled: isDisabled || undefined, readOnly: isReadOnly || undefined,
      "aria-expanded": open.isOpen, "aria-autocomplete": "list", "aria-labelledby": props["aria-labelledby"] || labelId,
      "aria-label": props["aria-label"], autoComplete: "off", autoCorrect: "off", spellCheck: "false", placeholder: props.placeholder,
      $nnTrigger: overlayId,
      onChange: (e) => onInput(e && e.target && e.target.value !== undefined ? e.target.value : e.value ?? ""),
      onKeyDown: (e) => { if (e.key === "Escape") open.close(); if (e.key === "ArrowDown" && !open.isOpen) { setFiltering(false); open.open(); } },
      onBlur: () => { if (!multiple && !props.allowsCustomValue) { const t = value == null ? "" : textOfKey(value); if (t !== inputValue) setInputValue(t); } },
    }],
    [GroupContext, { isDisabled, isInvalid, $nnTrigger: overlayId }],
    [OverlayTriggerStateContext, open],
    [PopoverContext, { trigger: "ComboBox", overlayId, placement: "bottom start", isNonModal: true }],
    [ListStateContext, c],
    // `items` / `defaultItems` reach the ListBox's render function (`<ListBox>{(item) => …}</ListBox>`), as React Aria's
    [ListBoxContext, { "aria-labelledby": labelId, items: props.items ?? props.defaultItems }],
    [ComboBoxValueContext, {}],
    [TextContext, { slots: { description: { id: descId }, errorMessage: { id: errorId } } }],
    [FieldErrorContext, validation.display],
  ] }, renderProps.children, hidden, empty && !props.allowsEmptyCollection && open.isOpen ? createElement(CloseWhenEmpty, { open }) : null));
});
// a ComboBox without allowsEmptyCollection closes its popover when the filter leaves nothing (React Aria's)
function CloseWhenEmpty({ open }) {
  useLayoutEffect(() => { open.close(); });
  return null;
}

export const ComboBoxValue = forwardRef(function ComboBoxValue(props, ref) {
  [props, ref] = useContextProps(props, ref, ComboBoxValueContext);
  const state = useContext(ComboBoxStateContext);
  const items = state ? state.selectedItems : [];
  const values = { selectedItems: items.map((i) => ({ ...i, id: [...(state ? state.collection.map : [])].find(([, v]) => v === i)?.[0] })), selectedText: listFormat(items.map((i) => i.textValue)), state, isPlaceholder: items.length === 0 };
  values.selectedItems = values.selectedItems.map((i) => ({ id: i.id, key: i.id, textValue: i.textValue, value: i.value, rendered: i.rendered }));
  const renderProps = useRenderProps({ ...props, values, defaultChildren: values.selectedText || props.placeholder, defaultClassName: "react-aria-ComboBoxValue" });
  return element("div", { ...mergeProps(domProps(props), renderProps), ref, "data-placeholder": on(values.isPlaceholder) }, props.render, values);
});

// ---- Autocomplete (a SearchField / TextField filtering a Menu or ListBox) ----

export function Autocomplete(props) {
  const [inputValue, setInputValue] = useControlled(props.inputValue, props.defaultInputValue ?? "", props.onInputChange);
  const fn = props.filter;
  const filter = useMemo(() => (fn ? (text, key) => fn(text || "", inputValue, { key }) : null), [fn, inputValue]);
  return createElement(Provider, { values: [
    [AutocompleteStateContext, { inputValue, setInputValue, filter }],
    [FieldInputContext, { value: inputValue, onChange: setInputValue,
      "aria-autocomplete": "list", autoComplete: "off", autoCorrect: "off", spellCheck: "false", enterKeyHint: "go" }],
  ] }, props.children);
}
export const SelectableCollectionContext = createContext(null);
export { FieldInputContext };

// ---- TagGroup ----

export const TagGroup = forwardRef(function TagGroup(props, ref) {
  [props, ref] = useContextProps(props, ref, TagGroupContext);
  const selection = useSelection(props);
  const c = useCollection(selection, { kind: "tags", onRemove: props.onRemove });
  const labelId = useId();
  const renderProps = useRenderProps({ className: props.className, style: props.style, children: props.children, defaultClassName: "react-aria-TagGroup", values: {} });
  return element("div", { ...mergeProps(domProps(props), renderProps), ref, slot: props.slot || undefined }, props.render, null,
    createElement(Provider, { values: [[TagListContext, c], [LabelContext, { id: labelId, elementType: "span" }],
      [TextContext, { slots: { description: {}, errorMessage: {} } }]] }, renderProps.children));
});

export const TagList = forwardRef(function TagList(props, ref) {
  const c = useContext(TagListContext);
  const children = renderItems(props.items, props.children);
  const isEmpty = !hasChildren(props);
  const values = { isEmpty, isFocused: false, isFocusVisible: false, state: c };
  const renderProps = useRenderProps({ className: props.className, style: props.style, defaultClassName: "react-aria-TagList", values });
  return element("div", { ...mergeProps(domProps(props), renderProps), ref, role: "grid", "data-empty": on(isEmpty) }, props.render, values,
    createElement(CollectionContext.Provider, { value: c }, isEmpty && props.renderEmptyState ? props.renderEmptyState(values) : children));
});

export const Tag = forwardRef(function Tag(props, ref) {
  const it = useItem(props, "tag");
  const c = it.c || {};
  const isDisabled = !!(props.isDisabled || (c.disabledKeys && c.disabledKeys.has(it.key)));
  const isSelected = c.isSelected ? c.isSelected(it.key) : false;
  const allowsRemoving = !!(c.onRemove);
  const { pressProps, isPressed } = usePress({ isDisabled, onPress: () => { if (c.selectionMode && c.selectionMode !== "none") c.toggle(it.key); } });
  const values = { isSelected, isDisabled, isHovered: false, isFocused: false, isFocusVisible: false, isPressed, allowsRemoving, selectionMode: c.selectionMode || "none", selectionBehavior: "toggle" };
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-Tag", values });
  const dp = domProps(props, { events: false });
  delete dp.id;
  return element("div", {
    ...mergeProps(dp, renderProps, pressProps), ref, role: "row", "aria-selected": c.selectionMode && c.selectionMode !== "none" ? isSelected : undefined,
    "aria-disabled": isDisabled || undefined,
    "data-selected": on(isSelected), "data-disabled": on(isDisabled), "data-pressed": on(isPressed), "data-allows-removing": on(allowsRemoving),
    "data-selection-mode": c.selectionMode && c.selectionMode !== "none" ? c.selectionMode : undefined,
  }, props.render, values, createElement("div", { role: "gridcell", style: { display: "contents" } },
    createElement(ButtonContext.Provider, { value: { slots: { [DEFAULT_SLOT]: {}, remove: { onPress: () => c.onRemove && c.onRemove(new Set([it.key])), "aria-label": "Remove" } } } }, renderProps.children)));
});

export { useFilter };
