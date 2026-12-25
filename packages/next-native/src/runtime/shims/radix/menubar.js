// @radix-ui/react-menubar: a row of menus (role=menubar) over the DropdownMenu shim's parts (menu.js; the menus present
// as DropdownMenu's: the app's popup under its trigger). The bar holds which menu is open
// (`value`, "" = none): one at a time. A tap on a trigger opens its menu and a tap on it again closes it; a tap on a
// sibling trigger while one is open switches to that one on the first tap (native's outside press closes the open
// menu and leaves the tap to the bar: NNOverlays.outsidePress); a mouse pointer entering a sibling trigger while a menu
// is open opens that one. Hardware keyboards: ArrowLeft / ArrowRight move focus between the triggers (Radix's roving
// focus, looping unless `loop={false}`), ArrowDown opens the focused trigger's menu, and in an open menu ArrowLeft /
// ArrowRight open the previous / next menu.
import { createContext, createElement, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useOverlay } from "../base-ui/overlay.js";
import { useControlled, withBaseUI } from "../base-ui/utils.js";
import { menuParts } from "./menu.js";
import { RadixRoot, useRadixRoot } from "./overlay.js";
import { flag, names, openState, part, scope } from "./utils.js";

const BarContext = createContext(null);
const MenuContext = createContext(null);
const base = menuParts("Menubar", "menu", "menubar", { side: "bottom", align: "start", own: { "data-radix-menubar-content": "" } });

function BarRoot(props) {
  const { value: valueProp, defaultValue = "", onValueChange, loop = true, dir, style, ...rest } = props;
  const [value, set] = useControlled(valueProp, defaultValue, onValueChange && ((v) => onValueChange(v)));
  const [tabStop, setTabStop] = useState(null);
  const items = useRef(new Map()); // menu value -> { ref, disabled }
  const latest = useRef(value);
  latest.current = value;
  const bar = useMemo(() => {
    const setValue = (v) => { if (v !== latest.current) { latest.current = v; set(v); } };
    return {
      setValue,
      open: (v) => { setValue(v); setTabStop(v); },
      close: () => setValue(""),
      /** Native's outside press comes just before the tap's click: a tap on a sibling trigger opens that menu in the
       *  same turn, so the bar goes from one menu to the other (Radix: onValueChange("edit"), no "" between). */
      closeSoon: (v) => setTimeout(() => { if (latest.current === v) setValue(""); }, 0),
      /** The triggers' menu values in document order (enabled ones). */
      order() {
        const list = [...items.current].filter(([, i]) => !i.disabled && i.ref.current);
        list.sort(([, a], [, b]) => (a.ref.current.compareDocumentPosition(b.ref.current) & 4 ? -1 : 1));
        return list.map(([v]) => v);
      },
      items: items.current,
    };
  }, [set]);
  const ctx = { ...bar, value, tabStop, setTabStop, loop, dir };
  return createElement(BarContext.Provider, { value: ctx },
    part("div", { ...rest, style: style ? { outline: "none", ...style } : { outline: "none" } }, { role: "menubar", "data-orientation": "horizontal" }));
}

/** The value after `from` in the bar's order (`step` 1 or -1), wrapping when the bar loops. */
function next(bar, from, step) {
  const order = bar.order();
  if (step < 0) order.reverse();
  const i = order.indexOf(from);
  const rest = bar.loop ? [...order.slice(i + 1), ...order.slice(0, i + 1)] : order.slice(i + 1);
  return rest[0];
}

function BarMenu(props) {
  const bar = useContext(BarContext);
  const { value: valueProp, ...menuProps } = props;
  const auto = useId();
  const value = valueProp || auto;
  const ids = { triggerId: useId(), contentId: useId() };
  const triggerRef = useRef(null);
  // Radix: the bar's `open` / onOpenChange first, the Menu's own props over them (modal: false)
  const outside = useRef(false);
  const root = useRadixRoot({ open: bar.value === value, onOpenChange: (open) => { if (!open) { if (outside.current) bar.closeSoon(value); else bar.close(); } },
    modal: false, ...menuProps }, "menu", { keepMounted: true, parentMenu: null }, false);
  const native = useMemo(() => ({
    ...root.native,
    onDismiss: (e) => { outside.current = e && e.reason === "outside-press"; try { root.native.onDismiss(e); } finally { outside.current = false; } },
  }), [root.native]);
  const ctx = { ...root, native };
  return createElement(MenuContext.Provider, { value: { value, triggerRef, ...ids } }, createElement(RadixRoot, { ctx }, props.children));
}

function BarTrigger(props) {
  const bar = useContext(BarContext);
  const menu = useContext(MenuContext);
  const ctx = useOverlay("Menubar.Trigger");
  const { disabled = false, ...rest } = props;
  const [focused, setFocused] = useState(false);
  const open = bar.value === menu.value;
  useLayoutEffect(() => {
    bar.items.set(menu.value, { ref: menu.triggerRef, disabled });
    return () => { bar.items.delete(menu.value); };
  }, [bar.items, menu.value, menu.triggerRef, disabled]);
  const focusTo = (v) => { const el = v && bar.items.get(v)?.ref.current; if (el && el.focus) el.focus(); };
  return part("button", rest, {
    type: "button", role: "menuitem", id: menu.triggerId, ref: menu.triggerRef,
    "aria-haspopup": "menu", "aria-expanded": open, "aria-controls": open ? menu.contentId : undefined,
    tabIndex: bar.tabStop == null || bar.tabStop === menu.value ? 0 : -1, "data-orientation": "horizontal",
    "data-highlighted": flag(focused), "data-state": openState(open), "data-disabled": flag(disabled), disabled: disabled || undefined,
    $nnTrigger: ctx.id, $nnPart: "trigger",
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      if (open) bar.close(); else bar.open(menu.value);
    }),
    onPointerEnter: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented || e.pointerType !== "mouse" || !bar.value || open) return;
      bar.open(menu.value);
      focusTo(menu.value);
    }),
    onKeyDown: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      if (e.key === "ArrowDown") { bar.open(menu.value); e.preventDefault(); }
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step) { const v = next(bar, menu.value, bar.dir === "rtl" ? -step : step); if (v) { bar.setTabStop(v); focusTo(v); } e.preventDefault(); }
    }),
    onFocus: () => { setFocused(true); bar.setTabStop(menu.value); },
    onBlur: () => setFocused(false),
  });
}

function BarContent(props) {
  const bar = useContext(BarContext);
  const menu = useContext(MenuContext);
  const { onKeyDown, ...rest } = props;
  return createElement(base.Content, {
    id: menu.contentId, "aria-labelledby": menu.triggerId, ...rest,
    onKeyDown: (e) => {
      if (onKeyDown) onKeyDown(e);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const t = e.target;
      const inSub = t && t.closest && t.closest("[data-radix-menubar-content]") !== e.currentTarget;
      const isNext = (bar.dir === "rtl" ? -step : step) > 0;
      if ((isNext && t && t.getAttribute && t.getAttribute("data-radix-menubar-subtrigger") != null) || (inSub && !isNext)) return;
      const v = next(bar, menu.value, bar.dir === "rtl" ? -step : step);
      if (v) bar.open(v);
    },
  });
}

export const { Root, Menu, Trigger, Portal, Content, Group, Label, Item, CheckboxItem, RadioGroup, RadioItem, ItemIndicator, Separator, Arrow,
  Sub, SubTrigger, SubContent, Menubar, MenubarMenu, MenubarTrigger, MenubarPortal, MenubarContent, MenubarGroup, MenubarLabel, MenubarItem,
  MenubarCheckboxItem, MenubarRadioGroup, MenubarRadioItem, MenubarItemIndicator, MenubarSeparator, MenubarArrow, MenubarSub, MenubarSubTrigger,
  MenubarSubContent } = names("Menubar", {
  ...base, Root: BarRoot, Menu: BarMenu, Trigger: BarTrigger, Content: BarContent,
  SubTrigger: (props) => createElement(base.SubTrigger, { "data-radix-menubar-subtrigger": "", ...props }),
});
export const createMenubarScope = scope();
