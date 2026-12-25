// @ui-sdk/react/accordion: React state plus UI SDK's data-open / data-closed / data-disabled (data-index on items),
// styled by the app's CSS. `value` lists the open items; one at a time unless `multiple`; with collapsible={false}
// the open item cannot close (its trigger is aria-disabled). A panel (role region) is mounted while open
// (keepMounted / hiddenUntilFound keep it `hidden`) and while its exit animations run; --accordion-panel-height /
// -width are its own size, which native layout animations interpolate as UI SDK's measured px (controls-utils.js
// usePanel). `controller` (createAccordionController()): getValue / setValue / isOpen / open / close / toggle / openAll /
// closeAll / focus, reason imperative.
import { createContext, createElement, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { usePanel } from "./controls-utils.js";
import { changeDetails, createControlController, flag, named, openAttrs, part, useControlled, useController, writeDetails } from "./utils.js";

const AccordionContext = createContext(null);
const ItemContext = createContext(null);
const idPart = (v) => String(v).replace(/[\s%]/g, encodeURIComponent);

function Accordion(props) {
  const { value, defaultValue = [], onValueChange, multiple = false, collapsible = true, disabled = false, keepMounted = false,
    hiddenUntilFound = false, controller, debug, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const [items, setItems] = useState([]); // item values in mount order (data-index)
  const [register] = useState(() => (v) => {
    setItems((l) => [...l.filter((x) => !Object.is(x, v)), v]);
    return () => setItems((l) => l.filter((x) => !Object.is(x, v)));
  });
  const base = useId();
  const list = current || [];
  const isOpen = (v) => list.some((x) => Object.is(x, v));
  const locked = (v) => !collapsible && isOpen(v);
  const toggle = (v, d) => {
    if (locked(v)) return;
    const open = !isOpen(v);
    setValue(open ? (multiple ? [...list, v] : [v]) : list.filter((x) => !Object.is(x, v)), d);
  };
  const [triggers] = useState(() => new Map()); // value -> trigger ref (the controller's focus)
  const write = (next, o) => {
    const v = multiple ? next : next.slice(0, 1);
    if (disabled || (v.length === list.length && v.every((x) => isOpen(x)))) return false;
    if (!collapsible && !multiple && list.length && !v.length) return false; // the one open item stays
    return setValue(v, writeDetails(o));
  };
  useController(controller, {
    getValue: () => list,
    setValue: (v, o) => write(v || [], o),
    isOpen: (v) => isOpen(v),
    open: (v, o) => (isOpen(v) ? false : write(multiple ? [...list, v] : [v], o)),
    close: (v, o) => (!isOpen(v) || locked(v) ? false : write(list.filter((x) => !Object.is(x, v)), o)),
    toggle: (v, o) => (isOpen(v) ? (locked(v) ? false : write(list.filter((x) => !Object.is(x, v)), o)) : write(multiple ? [...list, v] : [v], o)),
    openAll: (o) => (multiple ? write([...new Set([...list, ...items])], o) : false),
    closeAll: (o) => write(collapsible ? [] : list, o),
    focus: (v) => { const r = triggers.get(v === undefined ? items[0] : v); if (r && r.current && r.current.focus) r.current.focus(); },
  }, "Accordion");
  const ctx = { isOpen, locked, toggle, disabled: !!disabled, keepMounted, hiddenUntilFound, items, register, base, triggers };
  return createElement(AccordionContext.Provider, { value: ctx },
    part("div", "accordion", rest, { value: list, disabled: !!disabled, multiple: !!multiple }, { "data-disabled": flag(disabled) }));
}

function AccordionItem(props) {
  const acc = useContext(AccordionContext);
  const made = useId();
  const { value = made, disabled: own, onOpenChange, onOpenChangeComplete, ...rest } = props;
  useLayoutEffect(() => acc.register(value), [acc.register, value]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = acc.isOpen(value);
  const disabled = !!(own || acc.disabled);
  const index = acc.items.findIndex((x) => Object.is(x, value));
  const state = { open, disabled, index };
  const attrs = { ...openAttrs(open), "data-disabled": flag(disabled) };
  const id = `${acc.base}-${idPart(value)}`;
  return createElement(ItemContext.Provider, { value: { value, state, attrs, id, onOpenChange, onOpenChangeComplete } },
    part("div", "accordion-item", rest, state, { ...attrs, "data-index": index < 0 ? undefined : String(index) }));
}

function AccordionHeader(props) {
  const item = useContext(ItemContext);
  return part("h3", "accordion-header", props, item.state, item.attrs);
}

function AccordionTrigger(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  const { disabled: own, ...rest } = props;
  const disabled = !!(own || item.state.disabled);
  const ref = useRef(null);
  useLayoutEffect(() => { acc.triggers.set(item.value, ref); return () => { acc.triggers.delete(item.value); }; }, [acc.triggers, item.value]);
  return part("button", "accordion-trigger", rest, { ...item.state, disabled }, {
    ref, id: `${item.id}-trigger`, type: "button", "aria-expanded": item.state.open, "aria-controls": `${item.id}-panel`,
    "aria-disabled": disabled || acc.locked(item.value) || undefined, ...item.attrs, "data-disabled": flag(disabled),
    onClick: (e) => {
      if (disabled || acc.locked(item.value)) return;
      const d = changeDetails("trigger-press", e);
      if (item.onOpenChange) item.onOpenChange(!item.state.open, d);
      if (!d.isCanceled) acc.toggle(item.value, d);
    },
  });
}

function AccordionPanel(props) {
  const acc = useContext(AccordionContext);
  const item = useContext(ItemContext);
  const { keepMounted, hiddenUntilFound, ...rest } = props;
  const panel = usePanel("accordion", item.state.open, item.onOpenChangeComplete);
  if (!panel.mounted && !(keepMounted ?? acc.keepMounted) && !(hiddenUntilFound ?? acc.hiddenUntilFound)) return null;
  return part("div", "accordion-panel", rest, item.state, {
    id: `${item.id}-panel`, role: "region", "aria-labelledby": `${item.id}-trigger`, hidden: panel.mounted ? undefined : true,
    ...item.attrs, ...panel.attrs, style: panel.style,
  });
}

named({ Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger });
export { Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger };
export const createAccordionController = createControlController;
