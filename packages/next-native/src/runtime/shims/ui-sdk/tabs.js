// @ui-sdk/react/tabs: React state plus UI SDK's attributes (data-selected, data-orientation, data-activation-direction:
// which way the selection moved on screen, from native layout), styled by the app's CSS. Uncontrolled tabs without a
// defaultValue select the first enabled tab (no onValueChange). One Tab stop; arrows move focus and select (reason
// list-navigation; with activation="manual" only focus). A panel shows while its tab is selected (keepMounted /
// hiddenUntilFound keep it `hidden`), with data-starting-style / data-ending-style around its enter and exit
// animations (the old one stays until native reports they ended). TabsIndicator gets the selected tab's box in the list
// from native layout as --active-tab-left / -right / -top / -bottom / -width / -height (px) and data-visible once
// measured. `controller` (createTabsController()): getValue / setValue / select / focus, reason imperative. Not kept: the
// indicator's `followHover` (touch has no hover).
import { createContext, createElement, useContext, useId, useRef } from "react";
import { usePanelPresence } from "../base-ui/disclosure.js";
import {
  IconContext, boxVars, elementOf, firstEnabled, rectOfElement, rove, useActivationDirection, useIconMark, useIndicatorBox,
  useItemIcons, useMarks, useRegister, useRegistry,
} from "./controls-utils.js";
import { changeDetails, createControlController, flag, named, part, useControlled, useController, writeDetails } from "./utils.js";

const TabsContext = createContext(null);
const idPart = (v) => String(v).replace(/[\s%]/g, encodeURIComponent);

function Tabs(props) {
  const { value, defaultValue, onValueChange, orientation: o, activation = "automatic", loop = true, hiddenUntilFound = false,
    controller, debug, ...rest } = props;
  const orientation = o === "vertical" ? "vertical" : "horizontal";
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const reg = useRegistry();
  const base = useId();
  const listRef = useRef(null);
  const [hasIcons, markList] = useMarks();
  const selected = current !== undefined ? current : firstEnabled(reg) ?? null;
  const first = useRef(undefined);
  const changed = useRef(false);
  if (first.current === undefined && selected != null) first.current = selected;
  else if (first.current !== undefined && !Object.is(selected, first.current)) changed.current = true;
  const direction = useActivationDirection(selected, (v) => rectOfElement(elementOf(reg, v)), orientation);
  const select = (v, reason, e) => {
    const it = reg.items.get(v);
    if (!it || it.disabled || Object.is(v, selected)) return;
    setValue(v, changeDetails(reason, e));
  };
  // the controller selects as a user would (disabled tabs never; null: none)
  const write = (v, o) => {
    if (Object.is(v, selected)) return false;
    if (v != null) { const it = reg.items.get(v); if (!it || it.disabled) return false; }
    return setValue(v, writeDetails(o));
  };
  useController(controller, { getValue: () => selected, setValue: write, select: write,
    focus: () => { const el = elementOf(reg, selected) || elementOf(reg, firstEnabled(reg)); if (el && el.focus) el.focus(); } }, "Tabs");
  const ctx = { value: selected, select, orientation, direction, activation, loop, hiddenUntilFound, reg, base, listRef,
    hasIcons, markList, changed: changed.current };
  const state = { value: selected, orientation, direction };
  return createElement(TabsContext.Provider, { value: ctx },
    part("div", "tabs", rest, state, { "data-orientation": orientation, "data-activation-direction": direction }));
}

function TabsList(props) {
  const t = useContext(TabsContext);
  return createElement(IconContext.Provider, { value: null }, part("div", "tabs-list", props, { orientation: t.orientation }, {
    ref: t.listRef, role: "tablist", "aria-orientation": t.orientation === "vertical" ? "vertical" : undefined,
    "data-orientation": t.orientation, "data-activation-direction": t.direction, "data-has-icons": flag(t.hasIcons),
  }));
}

function TabsTab(props) {
  const t = useContext(TabsContext);
  const { value, disabled = false, ...rest } = props;
  const ref = useRef(null);
  useRegister(t.reg, value, ref, disabled);
  const [hasIcon, mark] = useItemIcons(t.markList);
  const selected = t.value !== null && Object.is(t.value, value);
  const stop = t.value != null && t.reg.items.has(t.value) ? selected : firstEnabled(t.reg) === value;
  return createElement(IconContext.Provider, { value: mark }, part("button", "tabs-tab", rest, { selected, disabled: !!disabled }, {
    ref, type: "button", role: "tab", id: `${t.base}-tab-${idPart(value)}`, "aria-controls": `${t.base}-panel-${idPart(value)}`,
    "aria-selected": selected, "aria-disabled": disabled || undefined, tabIndex: stop ? 0 : -1,
    "data-selected": flag(selected), "data-disabled": flag(disabled), "data-orientation": t.orientation,
    "data-activation-direction": t.direction, "data-has-icon": flag(hasIcon),
    onClick: (e) => t.select(value, "item-press", e),
    onKeyDown: (e) => {
      if (e.shiftKey) return;
      const k = rove(e, t.reg, value, t.orientation, t.loop);
      if (k !== undefined && t.activation !== "manual") t.select(k, "list-navigation", e);
    },
  }));
}

function TabsTabIcon(props) {
  const { mirror = false, ...rest } = props;
  useIconMark();
  return part("span", "tabs-tab-icon", rest, { mirror: !!mirror }, { "aria-hidden": true, "data-mirror": flag(mirror) });
}

function TabsIndicator(props) {
  const t = useContext(TabsContext);
  const { followHover, renderBeforeHydration, style, ...rest } = props;
  const ref = useRef(null);
  const box = useIndicatorBox(() => t.listRef.current || (ref.current && ref.current.parentElement), () => elementOf(t.reg, t.value),
    () => [...t.reg.items.values()].map((it) => it.ref.current), t.value);
  const vars = boxVars("active-tab", box);
  const state = { orientation: t.orientation, direction: t.direction };
  return part("span", "tabs-indicator", { ...rest, style: typeof style === "function" ? (s) => ({ ...vars, ...style(s) }) : { ...vars, ...style } }, state, {
    ref, role: "presentation", "data-orientation": t.orientation, "data-activation-direction": t.direction, "data-visible": flag(box),
  });
}

function TabsPanel(props) {
  const t = useContext(TabsContext);
  const { value, keepMounted = false, hiddenUntilFound, ...rest } = props;
  const selected = t.value !== null && Object.is(t.value, value);
  const presence = usePanelPresence(selected);
  if (!presence.mounted && !keepMounted && !(hiddenUntilFound ?? t.hiddenUntilFound)) return null;
  const attrs = t.changed ? presence.attrs : { ...presence.attrs, "data-starting-style": undefined };
  return part("div", "tabs-panel", rest, { selected }, {
    role: "tabpanel", id: `${t.base}-panel-${idPart(value)}`, "aria-labelledby": `${t.base}-tab-${idPart(value)}`,
    hidden: presence.mounted ? undefined : true, tabIndex: 0,
    "data-selected": flag(selected), "data-orientation": t.orientation, "data-activation-direction": t.direction, ...attrs,
  });
}

named({ Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab, TabsTabIcon });
export const createTabsController = createControlController;
export { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab, TabsTabIcon };
