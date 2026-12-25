// Tabs, Accordion and Collapsible of the @base-ui/react shims: React state plus Base UI's data-* attributes
// (data-active, data-open, data-panel-open…); a closed panel is unmounted (or `hidden` with keepMounted), and CSS
// transitions and keyframes on those attributes run in the native style system. A panel animates as Base UI's: its
// size variables (--accordion-panel-height, --collapsible-panel-height) are `calc-size(auto, size)`, the panel's own
// size, which native layout animations interpolate as Base UI's measured px (DOM/NNLayoutAnimations); a closing panel
// stays with `data-ending-style` until native reports `animationsEnd`; an initially open one skips its mount animation
// until closed once. Approximated (dev warning): Tabs.Indicator's --active-tab-* measurements.
import { createContext, createElement, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { approximate, changeDetails, renderPart, useControlled, withBaseUI } from "./utils.js";

/** The panel's own size, which native measures (Base UI sets the measured px, `auto` once open). */
export const PANEL_SIZE = "calc-size(auto, size)";

/**
 * A panel's presence (Base UI's useCollapsiblePanel + useTransitionStatus): mounted while open and while its exit runs;
 * `starting` for the first frame of an open, `ending` while closing.
 */
export function usePanelPresence(open) {
  const [mounted, setMounted] = useState(open);
  const [status, setStatus] = useState(undefined);
  const initiallyOpen = useRef(open);
  if (open && !mounted) { setMounted(true); setStatus("starting"); }
  if (!open && mounted && status !== "ending") setStatus("ending");
  if (open && status === "ending") setStatus(undefined); // opened again while closing
  useLayoutEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => setStatus((s) => (s === "starting" ? undefined : s)));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => { if (!open) initiallyOpen.current = false; }, [open]);
  return {
    mounted: mounted || open,
    attrs: {
      "data-starting-style": status === "starting" ? "" : undefined,
      "data-ending-style": status === "ending" ? "" : undefined,
      // native: the exit's animations ended (DOM/NNLayoutAnimations); the panel goes (or is hidden when kept mounted)
      onAnimationsEnd: status === "ending" ? () => { setMounted(false); setStatus(undefined); } : undefined,
    },
    style: (name) => ({ [`--${name}-panel-height`]: PANEL_SIZE, [`--${name}-panel-width`]: PANEL_SIZE,
      ...(initiallyOpen.current && open ? { animationName: "none" } : {}) }),
  };
}

// ---- Tabs ----

const TabsContext = createContext(null);

function TabsRoot(props) {
  const { value, defaultValue = 0, onValueChange, orientation = "horizontal", ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  // Base UI ties each panel to its tab (aria-labelledby: the tab's id; the tab's aria-controls: the panel's), so a
  // reader names the panel by its tab: ids from the root's, or a tab's own id (recorded as the tabs render, before
  // their panels) (halo-a11y)
  const base = useId(), ids = useRef(new Map()).current;
  const idOf = (kind, v) => `${base}-${kind}-${String(v).replace(/\s/g, "_")}`;
  const tabs = { value: current, setValue, orientation, ids, idOf };
  return createElement(TabsContext.Provider, { value: tabs },
    renderPart("div", rest, { orientation, activationDirection: "none" }, { "data-orientation": orientation, "data-activation-direction": "none" }));
}

function TabsList(props) {
  const t = useContext(TabsContext);
  const { activateOnFocus, loopFocus, ...rest } = props;
  return renderPart("div", rest, { orientation: t.orientation }, { role: "tablist", "aria-orientation": t.orientation, "data-orientation": t.orientation });
}

function TabsTab(props) {
  const t = useContext(TabsContext);
  const { value, disabled, nativeButton, ...rest } = props;
  const active = Object.is(t.value, value);
  const id = rest.id ?? t.idOf("tab", value);
  t.ids.set(value, id);
  return renderPart("button", rest, { active, disabled: !!disabled, orientation: t.orientation }, {
    type: "button", role: "tab", id, "aria-controls": active ? t.idOf("panel", value) : undefined, "aria-selected": active, disabled: disabled || undefined,
    "data-active": active ? "" : undefined, "data-disabled": disabled ? "" : undefined, "data-orientation": t.orientation,
    onClick: withBaseUI((e) => { if (!disabled && !active && !e.baseUIHandlerPrevented) t.setValue(value, changeDetails("none", e)); }),
  });
}

function TabsPanel(props) {
  const t = useContext(TabsContext);
  const { value, keepMounted, ...rest } = props;
  const hidden = !Object.is(t.value, value);
  if (hidden && !keepMounted) return null;
  return renderPart("div", rest, { hidden, orientation: t.orientation }, {
    role: "tabpanel", id: t.idOf("panel", value), "aria-labelledby": t.ids.get(value) ?? t.idOf("tab", value), hidden: hidden || undefined, "data-hidden": hidden ? "" : undefined, "data-orientation": t.orientation,
  });
}

function TabsIndicator(props) {
  approximate("tabs-indicator", "Tabs.Indicator has no --active-tab-* measurements; style the active tab (data-active) instead");
  const { renderBeforeHydration, ...rest } = props;
  return renderPart("span", rest, {}, { "aria-hidden": true, hidden: true });
}

export const Tabs = { Root: TabsRoot, List: TabsList, Tab: TabsTab, Panel: TabsPanel, Indicator: TabsIndicator };
export { TabsRoot, TabsList, TabsTab, TabsPanel, TabsIndicator };

// ---- Collapsible ----

const CollapsibleContext = createContext(null);

function CollapsibleRoot(props) {
  const { open, defaultOpen = false, onOpenChange, disabled = false, ...rest } = props;
  const [isOpen, setOpen] = useControlled(open, defaultOpen, onOpenChange);
  const panelId = useId();
  return createElement(CollapsibleContext.Provider, { value: { open: !!isOpen, setOpen, disabled, panelId } },
    renderPart("div", rest, { open: !!isOpen, disabled }, { "data-open": isOpen ? "" : undefined, "data-closed": isOpen ? undefined : "", "data-disabled": disabled ? "" : undefined }));
}

function CollapsibleTrigger(props) {
  const c = useContext(CollapsibleContext);
  const { nativeButton, ...rest } = props;
  return renderPart("button", rest, { open: c.open, disabled: c.disabled }, {
    type: "button", "aria-expanded": c.open, "aria-controls": c.panelId, disabled: c.disabled || undefined,
    "data-panel-open": c.open ? "" : undefined, "data-disabled": c.disabled ? "" : undefined,
    onClick: withBaseUI((e) => { if (!c.disabled && !e.baseUIHandlerPrevented) c.setOpen(!c.open, changeDetails("trigger-press", e)); }),
  });
}

function CollapsiblePanel(props) {
  const c = useContext(CollapsibleContext);
  const { keepMounted, hiddenUntilFound, ...rest } = props;
  const presence = usePanelPresence(c.open);
  if (!presence.mounted && !keepMounted && !hiddenUntilFound) return null;
  return renderPart("div", rest, { open: c.open }, {
    id: c.panelId, hidden: presence.mounted ? undefined : true, "data-open": c.open ? "" : undefined, "data-closed": c.open ? undefined : "",
    ...presence.attrs, style: presence.style("collapsible"),
  });
}

export const Collapsible = { Root: CollapsibleRoot, Trigger: CollapsibleTrigger, Panel: CollapsiblePanel };
export { CollapsibleRoot, CollapsibleTrigger, CollapsiblePanel };

// ---- Accordion ----

const AccordionContext = createContext(null);
const ItemContext = createContext(null);

function AccordionRoot(props) {
  const { value, defaultValue = [], onValueChange, multiple = false, openMultiple, disabled = false, orientation = "vertical",
    keepMounted, hiddenUntilFound, loopFocus, ...rest } = props;
  const many = openMultiple ?? multiple;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const list = current || [];
  const toggle = (v, open, e) => setValue(open ? (many ? [...list, v] : [v]) : list.filter((x) => !Object.is(x, v)), changeDetails("trigger-press", e));
  const acc = { value: list, toggle, disabled, orientation, keepMounted: keepMounted || hiddenUntilFound };
  return createElement(AccordionContext.Provider, { value: acc },
    renderPart("div", rest, { disabled, orientation }, { "data-orientation": orientation, "data-disabled": disabled ? "" : undefined })); // no role (Base UI's root)
}

function AccordionItem(props) {
  const acc = useContext(AccordionContext);
  const fallback = useId();
  const { value = fallback, disabled: own, onOpenChange, ...rest } = props;
  const open = acc.value.some((x) => Object.is(x, value));
  const disabled = !!(own || acc.disabled);
  const item = { value, open, disabled, panelId: fallback + "-panel", triggerId: fallback + "-trigger", onOpenChange };
  const attrs = { "data-open": open ? "" : undefined, "data-closed": open ? undefined : "", "data-disabled": disabled ? "" : undefined };
  return createElement(ItemContext.Provider, { value: { ...item, attrs } }, renderPart("div", rest, { open, disabled }, attrs));
}

function AccordionHeader(props) {
  const item = useContext(ItemContext);
  return renderPart("h3", props, { open: item.open, disabled: item.disabled }, item.attrs);
}

function AccordionTrigger(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  const { nativeButton, ...rest } = props;
  return renderPart("button", rest, { open: item.open, disabled: item.disabled }, {
    id: item.triggerId, type: "button", "aria-expanded": item.open, "aria-controls": item.panelId, disabled: item.disabled || undefined,
    "data-panel-open": item.open ? "" : undefined, "data-disabled": item.disabled ? "" : undefined,
    onClick: withBaseUI((e) => {
      if (item.disabled || e.baseUIHandlerPrevented) return;
      if (item.onOpenChange) item.onOpenChange(!item.open, changeDetails("trigger-press", e));
      acc.toggle(item.value, !item.open, e);
    }),
  });
}

function AccordionPanel(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  const { keepMounted, hiddenUntilFound, ...rest } = props;
  const presence = usePanelPresence(item.open);
  if (!presence.mounted && !(keepMounted ?? acc.keepMounted) && !hiddenUntilFound) return null;
  return renderPart("div", rest, { open: item.open, orientation: acc.orientation }, {
    id: item.panelId, role: "region", "aria-labelledby": item.triggerId, hidden: presence.mounted ? undefined : true, "data-orientation": acc.orientation, ...item.attrs,
    ...presence.attrs, style: presence.style("accordion"),
  });
}

export const Accordion = { Root: AccordionRoot, Item: AccordionItem, Header: AccordionHeader, Trigger: AccordionTrigger, Panel: AccordionPanel };
export { AccordionRoot, AccordionItem, AccordionHeader, AccordionTrigger, AccordionPanel };
