// @radix-ui/react-tabs, react-accordion and react-collapsible: React state plus Radix's data-state/data-orientation
// attributes, styled by the app's CSS (native style system). A closed panel is unmounted; with forceMount it stays
// shown (Radix's Presence: `hidden` only when not present, and forceMount is present), marked `data-state="closed"` /
// "inactive" for the app's CSS to hide or clip (shadcn-v4's collapsible code blocks: `data-[state=closed]:max-h-64`);
// it animates as the Base UI shims' panels (base-ui/disclosure.js): --radix-accordion-content-height and
// --radix-collapsible-content-height are the panel's own size (`calc-size(auto, size)`), which native layout
// animations interpolate as Radix's measured px, and a closing panel stays until native reports its exit animation ended.
import { createContext, createElement, useContext, useId } from "react";
import { PANEL_SIZE, usePanelPresence } from "../base-ui/disclosure.js";
import { useControlled, withBaseUI } from "../base-ui/utils.js";
import { flag, names, openState, part, scope } from "./utils.js";

const one = (fn) => fn && ((v) => fn(v));

/** A panel's element: mounted while open or closing (presence), Radix's size variables as the panel's own size. */
function panel(name, open, props, own) {
  const { forceMount, style, ...rest } = props;
  const presence = usePanelPresence(open);
  if (!presence.mounted && !forceMount) return null;
  const sizes = { [`--radix-${name}-content-height`]: PANEL_SIZE, [`--radix-${name}-content-width`]: PANEL_SIZE,
    ...(presence.style("x").animationName ? { animationName: "none" } : {}) };
  return part("div", { ...rest, style: style ? { ...sizes, ...style } : sizes }, {
    ...own, "data-state": openState(open), ...presence.attrs,
  });
}

// ---- Tabs ----

const TabsContext = createContext(null);

function TabsRoot(props) {
  const { value, defaultValue, onValueChange, orientation = "horizontal", dir, activationMode, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, one(onValueChange));
  const base = useId();
  return createElement(TabsContext.Provider, { value: { value: current, setValue, orientation, base } },
    part("div", rest, { dir, "data-orientation": orientation }));
}

function TabsList(props) {
  const t = useContext(TabsContext);
  const { loop, ...rest } = props;
  return part("div", rest, { role: "tablist", "aria-orientation": t.orientation, "data-orientation": t.orientation });
}

function TabsTrigger(props) {
  const t = useContext(TabsContext);
  const { value, disabled, ...rest } = props;
  const active = t.value === value;
  return part("button", rest, {
    type: "button", role: "tab", id: `${t.base}-trigger-${value}`, "aria-selected": active, "aria-controls": `${t.base}-content-${value}`,
    disabled: disabled || undefined, tabIndex: active ? 0 : -1,
    "data-state": active ? "active" : "inactive", "data-disabled": flag(disabled), "data-orientation": t.orientation,
    onClick: withBaseUI((e) => { if (!disabled && !active && !e.baseUIHandlerPrevented) t.setValue(value); }),
  });
}

function TabsContent(props) {
  const t = useContext(TabsContext);
  const { value, forceMount, ...rest } = props;
  const active = t.value === value;
  if (!active && !forceMount) return null;
  return part("div", rest, {
    role: "tabpanel", id: `${t.base}-content-${value}`, "aria-labelledby": `${t.base}-trigger-${value}`, tabIndex: 0,
    "data-state": active ? "active" : "inactive", "data-orientation": t.orientation,
  });
}

export const tabs = names("Tabs", { Root: TabsRoot, List: TabsList, Trigger: TabsTrigger, Content: TabsContent });
export const createTabsScope = scope();

// ---- Collapsible ----

const CollapsibleContext = createContext(null);

function CollapsibleRoot(props) {
  const { open, defaultOpen = false, onOpenChange, disabled, ...rest } = props;
  const [isOpen, setOpen] = useControlled(open, defaultOpen, one(onOpenChange));
  const id = useId();
  return createElement(CollapsibleContext.Provider, { value: { open: !!isOpen, setOpen, disabled, id } },
    part("div", rest, { "data-state": openState(isOpen), "data-disabled": flag(disabled) }));
}

function CollapsibleTrigger(props) {
  const c = useContext(CollapsibleContext);
  return part("button", props, {
    type: "button", "aria-controls": c.id, "aria-expanded": c.open, disabled: c.disabled || undefined,
    "data-state": openState(c.open), "data-disabled": flag(c.disabled),
    onClick: withBaseUI((e) => { if (!c.disabled && !e.baseUIHandlerPrevented) c.setOpen(!c.open); }),
  });
}

function CollapsibleContent(props) {
  const c = useContext(CollapsibleContext);
  return panel("collapsible", c.open, props, { id: c.id, "data-disabled": flag(c.disabled) });
}

export const collapsible = names("Collapsible", { Root: CollapsibleRoot, Trigger: CollapsibleTrigger, Content: CollapsibleContent });
export const createCollapsibleScope = scope();

// ---- Accordion ----

const AccordionContext = createContext(null);
const ItemContext = createContext(null);

function AccordionRoot(props) {
  const { type = "single", value, defaultValue, onValueChange, collapsible = false, disabled, orientation = "vertical", dir, ...rest } = props;
  const multiple = type === "multiple";
  const [current, setValue] = useControlled(value, defaultValue ?? (multiple ? [] : ""), one(onValueChange));
  const list = multiple ? current || [] : current ? [current] : [];
  const toggle = (v, open) => {
    if (multiple) setValue(open ? [...list, v] : list.filter((x) => x !== v));
    else if (open) setValue(v);
    else if (collapsible) setValue("");
  };
  const acc = { list, toggle, disabled, orientation, lockOpen: !multiple && !collapsible };
  return createElement(AccordionContext.Provider, { value: acc }, part("div", rest, { dir, "data-orientation": orientation }));
}

function AccordionItem(props) {
  const acc = useContext(AccordionContext);
  const { value, disabled: own, ...rest } = props;
  const open = acc.list.includes(value);
  const disabled = !!(own || acc.disabled);
  const id = useId();
  const attrs = { "data-state": openState(open), "data-disabled": flag(disabled), "data-orientation": acc.orientation };
  return createElement(ItemContext.Provider, { value: { value, open, disabled, id, attrs } }, part("div", rest, attrs));
}

function AccordionHeader(props) {
  return part("h3", props, useContext(ItemContext).attrs);
}

function AccordionTrigger(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  const locked = item.open && acc.lockOpen;
  return part("button", props, {
    type: "button", id: `${item.id}-trigger`, "aria-controls": `${item.id}-content`, "aria-expanded": item.open,
    "aria-disabled": locked || undefined, disabled: item.disabled || undefined, ...item.attrs,
    onClick: withBaseUI((e) => { if (!item.disabled && !locked && !e.baseUIHandlerPrevented) acc.toggle(item.value, !item.open); }),
  });
}

function AccordionContent(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  return panel("accordion", item.open, props, {
    id: `${item.id}-content`, role: "region", "aria-labelledby": `${item.id}-trigger`,
    "data-disabled": flag(item.disabled), "data-orientation": acc.orientation,
  });
}

export const accordion = names("Accordion", {
  Root: AccordionRoot, Item: AccordionItem, Header: AccordionHeader, Trigger: AccordionTrigger, Content: AccordionContent,
});
export const createAccordionScope = scope();
