// react-aria-components' Disclosure, DisclosureGroup and Tabs without React Aria's DOM hooks (SPEC §10.1). A
// DisclosurePanel stays mounted (React Aria hides it with `hidden="until-found"`); its `--disclosure-panel-height` /
// `-width` are the panel's own size while expanded (`calc-size(auto, size)`, which native layout animations interpolate
// as React Aria's measured px) and 0 while it collapses, then it is hidden once native reports the animation ended
// (Base UI's panel presence: base-ui/disclosure.js). Tabs: the first enabled Tab is selected by default; only the
// selected TabPanel renders (unless shouldForceMount).
import { createContext, createElement, forwardRef, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDisclosureGroupState } from "react-stately/useDisclosureGroupState";
import { PANEL_SIZE } from "../base-ui/disclosure.js";
import { DEFAULT_SLOT, Provider, domProps, element, keySet, mergeProps, on, useContextProps, useControlled, useFocusRing, useId, usePress, useRenderProps } from "./utils.js";
import { ButtonContext, HeadingContext } from "./controls.js";

export const DisclosureContext = createContext(null);
export const DisclosureStateContext = createContext(null);
export const DisclosureGroupStateContext = createContext(null);
const InternalDisclosureContext = createContext(null);

export const DisclosureGroup = forwardRef(function DisclosureGroup(props, ref) {
  const state = useDisclosureGroupState(props);
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-DisclosureGroup", values: { isDisabled: state.isDisabled, state } });
  return element("div", { ...mergeProps(domProps(props), renderProps), ref, "data-disabled": on(props.isDisabled) }, props.render, null,
    createElement(DisclosureGroupStateContext.Provider, { value: state }, renderProps.children));
});

export const Disclosure = forwardRef(function Disclosure(props, ref) {
  [props, ref] = useContextProps(props, ref, DisclosureContext);
  const group = useContext(DisclosureGroupStateContext);
  const auto = useId();
  const id = props.id || auto;
  const [own, setOwn] = useControlled(group ? undefined : props.isExpanded, props.defaultExpanded ?? false, group ? undefined : props.onExpandedChange);
  const isExpanded = group ? group.expandedKeys.has(id) : !!own;
  const isDisabled = !!(props.isDisabled || (group && group.isDisabled));
  const state = useMemo(() => ({
    isExpanded,
    setExpanded: (v) => { if (!!v === isExpanded) return; if (group) { group.toggleKey(id); if (props.onExpandedChange) props.onExpandedChange(!!v); } else setOwn(!!v); },
    expand() { this.setExpanded(true); }, collapse() { this.setExpanded(false); }, toggle() { this.setExpanded(!isExpanded); },
  }), [isExpanded, group, id, props.onExpandedChange, setOwn]);
  const panelId = useId(), buttonId = useId();
  const { focusProps, isFocusVisible } = useFocusRing({ within: true });
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-Disclosure",
    values: { isExpanded, isDisabled, isFocusVisibleWithin: isFocusVisible, state } });
  const dp = domProps(props);
  delete dp.id;
  return element("div", {
    ...mergeProps(dp, renderProps, focusProps), ref,
    "data-expanded": on(isExpanded), "data-disabled": on(isDisabled), "data-focus-visible-within": on(isFocusVisible),
  }, props.render, null, createElement(Provider, { values: [
    [ButtonContext, { slots: { [DEFAULT_SLOT]: {}, trigger: {
      id: buttonId, "aria-expanded": isExpanded, "aria-controls": panelId, isDisabled, onPress: () => state.toggle(),
    } } }],
    [InternalDisclosureContext, { panelId, buttonId, isExpanded }],
    [DisclosureStateContext, state],
  ] }, renderProps.children));
});

export const DisclosurePanel = forwardRef(function DisclosurePanel(props, ref) {
  const { panelId, buttonId, isExpanded } = useContext(InternalDisclosureContext) || {};
  const { role = "group" } = props;
  const [closing, setClosing] = useState(false);
  const was = useRef(isExpanded);
  if (was.current && !isExpanded && !closing) setClosing(true);
  if (isExpanded && closing) setClosing(false);
  useLayoutEffect(() => { was.current = isExpanded; });
  const { focusProps, isFocusVisible } = useFocusRing({ within: true });
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-DisclosurePanel", values: { isFocusVisibleWithin: isFocusVisible } });
  const hidden = !isExpanded && !closing;
  const size = isExpanded ? PANEL_SIZE : "0px";
  return element("div", {
    ...mergeProps(domProps(props), renderProps, focusProps),
    ref,
    id: panelId,
    role,
    "aria-labelledby": buttonId,
    hidden: hidden || undefined,
    "aria-hidden": !isExpanded || undefined,
    style: { "--disclosure-panel-width": size, "--disclosure-panel-height": size, ...renderProps.style },
    "data-focus-visible-within": on(isFocusVisible),
    // native: the collapse's transition ended (DOM/NNLayoutAnimations); then the panel is hidden
    onAnimationsEnd: closing ? () => setClosing(false) : undefined,
  }, props.render, null, createElement(HeadingContext.Provider, { value: null }, props.children));
});

// ---- Tabs ----

export const TabsContext = createContext(null);
export const TabListStateContext = createContext(null);
const TabsInternal = createContext(null);

export const Tabs = forwardRef(function Tabs(props, ref) {
  [props, ref] = useContextProps(props, ref, TabsContext);
  const orientation = props.orientation || "horizontal";
  const [tabs, setTabs] = useState(() => []); // registered tabs, in order: {id, isDisabled}
  const disabledKeys = useMemo(() => keySet(props.disabledKeys), [props.disabledKeys]);
  const firstEnabled = tabs.find((t) => !t.isDisabled && !disabledKeys.has(t.id) && !props.isDisabled);
  const [selected, setSelected] = useControlled(props.selectedKey, props.defaultSelectedKey, props.onSelectionChange);
  const selectedKey = selected ?? (firstEnabled ? firstEnabled.id : null);
  const register = (id, isDisabled) => setTabs((list) => {
    const i = list.findIndex((t) => t.id === id);
    if (i >= 0 && list[i].isDisabled === isDisabled) return list;
    if (i >= 0) { const next = list.slice(); next[i] = { id, isDisabled }; return next; }
    return [...list, { id, isDisabled }];
  });
  const unregister = (id) => setTabs((list) => list.filter((t) => t.id !== id));
  const state = { selectedKey, setSelectedKey: (k) => { if (k !== selectedKey) setSelected(k); }, isDisabled: !!props.isDisabled, disabledKeys,
    orientation, register, unregister, keyboardActivation: props.keyboardActivation || "automatic", idPrefix: useId() };
  const { focusProps, isFocused, isFocusVisible } = useFocusRing({ within: true });
  const values = { orientation, isFocusWithin: isFocused, isFocusVisible };
  const children = typeof props.children === "function" ? props.children({ orientation, defaultChildren: null }) : props.children;
  const renderProps = useRenderProps({ ...props, children, defaultClassName: "react-aria-Tabs", values });
  return element("div", {
    ...mergeProps(domProps(props), renderProps, focusProps), ref, slot: props.slot || undefined,
    "data-focused": on(isFocused), "data-orientation": orientation, "data-focus-visible": on(isFocusVisible), "data-disabled": on(props.isDisabled),
  }, props.render, values, createElement(Provider, { values: [[TabListStateContext, state], [TabsInternal, state]] }, renderProps.children));
});

export const TabList = forwardRef(function TabList(props, ref) {
  const state = useContext(TabListStateContext);
  const orientation = state ? state.orientation : "horizontal";
  const renderProps = useRenderProps({ ...props, children: null, defaultClassName: "react-aria-TabList", values: { orientation, state } });
  const items = props.items ? [...props.items].map((item, i) => {
    const el = typeof props.children === "function" ? props.children(item) : null;
    return el ? { ...el, key: String(el.props.id ?? item.id ?? item.key ?? i), props: el.props.id == null ? { ...el.props, id: item.id ?? item.key } : el.props } : null;
  }) : props.children;
  return element("div", {
    ...mergeProps(domProps(props), renderProps), ref, role: "tablist", "aria-orientation": orientation, "data-orientation": orientation || undefined,
  }, props.render, null, items);
});

const tabId = (state, id) => `${state.idPrefix}-tab-${id}`;
const panelId = (state, id) => `${state.idPrefix}-tabpanel-${id}`;

export const Tab = forwardRef(function Tab(props, ref) {
  const state = useContext(TabListStateContext);
  const auto = useId();
  const id = props.id ?? auto;
  const isDisabled = !!(props.isDisabled || (state && (state.isDisabled || state.disabledKeys.has(id))));
  useLayoutEffect(() => { if (state) state.register(id, isDisabled); });
  useLayoutEffect(() => () => { if (state) state.unregister(id); }, [id]);
  const isSelected = !!state && state.selectedKey === id;
  const { pressProps, isPressed } = usePress({ isDisabled, onPress: () => state && state.setSelectedKey(id) }, { readsPressed: typeof props.className === "function" });
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const values = { isSelected, isDisabled, isFocused, isFocusVisible, isPressed, isHovered: false };
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-Tab", values });
  const dp = domProps(props, { events: false });
  delete dp.id;
  return element(props.href ? "a" : "div", {
    ...mergeProps(dp, renderProps, focusProps, pressProps),
    ref, href: props.href, role: "tab",
    id: state ? tabId(state, id) : undefined,
    "aria-selected": isSelected, "aria-disabled": isDisabled || undefined, "aria-controls": isSelected && state ? panelId(state, id) : undefined,
    tabIndex: isSelected ? 0 : -1,
    "data-selected": on(isSelected), "data-disabled": on(isDisabled), "data-focused": on(isFocused),
    "data-focus-visible": on(isFocusVisible), "data-pressed": on(isPressed),
  }, props.render, values, createElement(SelectionIndicatorContext.Provider, { value: { isSelected } }, renderProps.children));
});

export const TabPanels = forwardRef(function TabPanels(props, ref) {
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-TabPanels", values: {} });
  return element("div", { ...mergeProps(domProps(props), renderProps), ref }, props.render, null);
});

export const TabPanel = forwardRef(function TabPanel(props, ref) {
  const state = useContext(TabsInternal);
  const auto = useId();
  const id = props.id ?? auto;
  const isSelected = !!state && state.selectedKey === id;
  const { focusProps, isFocused, isFocusVisible } = useFocusRing();
  const renderProps = useRenderProps({ ...props, id: undefined, defaultClassName: "react-aria-TabPanel",
    values: { isFocused, isFocusVisible, isInert: !isSelected, isEntering: false, isExiting: false, state } });
  if (!isSelected && !props.shouldForceMount) return null;
  const dp = domProps(props);
  delete dp.id;
  return element("div", {
    ...mergeProps(dp, isSelected ? focusProps : null, renderProps),
    ref,
    role: "tabpanel",
    id: state ? panelId(state, id) : undefined,
    "aria-labelledby": state ? tabId(state, id) : undefined,
    tabIndex: isSelected ? 0 : undefined,
    inert: !isSelected || props.inert ? true : undefined,
    "data-focused": on(isFocused), "data-focus-visible": on(isFocusVisible), "data-inert": !isSelected ? "true" : undefined,
  }, props.render, null);
});

/** SelectionIndicator (React Aria 1.13+): drawn inside the selected Tab / ToggleButton only. */
export const SelectionIndicatorContext = createContext(null);
export function SelectionIndicator(props) {
  const ctx = useContext(SelectionIndicatorContext);
  if (ctx && !ctx.isSelected) return null;
  const renderProps = useRenderProps({ ...props, defaultClassName: "react-aria-SelectionIndicator", values: { isSelected: true } });
  return element("div", { ...mergeProps(domProps(props), renderProps) }, props.render, null);
}
