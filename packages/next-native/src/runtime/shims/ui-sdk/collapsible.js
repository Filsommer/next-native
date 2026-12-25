// @ui-sdk/react/collapsible: React state plus UI SDK's data-open / data-closed / data-disabled on every part, styled
// by the app's CSS. The panel is mounted while open (keepMounted / hiddenUntilFound keep it `hidden`) and while its exit
// animations run; --collapsible-panel-height / -width are its own size, which native layout animations interpolate as
// UI SDK's measured px (controls-utils.js usePanel). `controller` (createCollapsibleController()): isOpen / setOpen /
// open / close / toggle / focus, reason imperative.
import { createContext, createElement, useContext, useId, useRef } from "react";
import { usePanel } from "./controls-utils.js";
import { changeDetails, createControlController, flag, named, openAttrs, part, useControlled, useController, writeDetails } from "./utils.js";

const CollapsibleContext = createContext(null);

function Collapsible(props) {
  const { open, defaultOpen = false, onOpenChange, onOpenChangeComplete, disabled = false, controller, debug, ...rest } = props;
  const [isOpen, setOpen] = useControlled(open, defaultOpen, onOpenChange);
  const id = useId();
  const trigger = useRef(null);
  const write = (next, o) => (disabled || !!next === !!isOpen ? false : setOpen(!!next, writeDetails(o)));
  useController(controller, { isOpen: () => !!isOpen, setOpen: write, open: (o) => write(true, o), close: (o) => write(false, o),
    toggle: (o) => write(!isOpen, o), focus: () => trigger.current && trigger.current.focus() }, "Collapsible");
  const state = { open: !!isOpen, disabled: !!disabled };
  const attrs = { ...openAttrs(state.open), "data-disabled": flag(disabled) };
  return createElement(CollapsibleContext.Provider, { value: { ...state, setOpen, id, attrs, onOpenChangeComplete, trigger } },
    part("div", "collapsible", rest, state, attrs));
}

function CollapsibleTrigger(props) {
  const c = useContext(CollapsibleContext);
  return part("button", "collapsible-trigger", props, { open: c.open, disabled: c.disabled }, {
    ref: c.trigger, id: `${c.id}-trigger`, type: "button", "aria-expanded": c.open, "aria-controls": `${c.id}-panel`, "aria-disabled": c.disabled || undefined,
    ...c.attrs,
    onClick: (e) => { if (!c.disabled) c.setOpen(!c.open, changeDetails("trigger-press", e)); },
  });
}

function CollapsiblePanel(props) {
  const c = useContext(CollapsibleContext);
  const { keepMounted, hiddenUntilFound, ...rest } = props;
  const panel = usePanel("collapsible", c.open, c.onOpenChangeComplete);
  if (!panel.mounted && !keepMounted && !hiddenUntilFound) return null;
  return part("div", "collapsible-panel", rest, { open: c.open, disabled: c.disabled }, {
    id: `${c.id}-panel`, hidden: panel.mounted ? undefined : true, ...c.attrs, ...panel.attrs, style: panel.style,
  });
}

named({ Collapsible, CollapsiblePanel, CollapsibleTrigger });
export { Collapsible, CollapsiblePanel, CollapsibleTrigger };
export const createCollapsibleController = createControlController;
