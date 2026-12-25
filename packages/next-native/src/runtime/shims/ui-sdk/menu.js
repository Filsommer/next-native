// Menu renders the app's content in a popup or sheet. An item's onSelect runs first
// (preventDefault keeps the menu open and skips `onAction`) then the menu's `onAction(value)`, a returned Promise keeps
// the item pending and the menu open; checkbox / radio items report to their own callbacks and the menu's
// `onCheckedChange` / `onValueChange`; `shortcut` shows ⌘N / Ctrl+N. `MenuContextTrigger` opens it on a long-press.
// Data menus (`items`) render the same parts.
import { Fragment, createContext, createElement, useContext, useId, useLayoutEffect, useState } from "react";
import { OverlayContext } from "../base-ui/overlay.js";
import { ContextMenuTrigger as BaseContextTrigger } from "../base-ui/context-menu.js";
import { SdkRoot, anchoredContent, createController, sdkShortcut, sdkTrigger, useOverlay, useSdkRoot } from "./overlay.js";
import { changeDetails, flag, group, groupLabel, named, part, sdkHandlers, shortcutText, useControlled, withBaseUI } from "./utils.js";

const MenuApi = createContext(null); // the outermost menu's callbacks
/** A Menubar's state (menubar.js): which of its menus is open, one at a time. */
export const MenubarContext = createContext(null);
const ItemContext = createContext({ checked: false, disabled: false });
const RadioContext = createContext(null);


function Menu(props) {
  const { items, onAction, onCheckedChange, onValueChange, loop, delay, itemShortcuts, pendingAnnouncement, children, ...rest } = props;
  const parent = useContext(OverlayContext);
  const bar = useContext(MenubarContext);
  const barId = useId();
  if (bar && rest.open === undefined) {
    // in a menubar: open while the bar says so (a tap on a sibling trigger moves the bar to that menu); always a popover
    const own = rest.onOpenChange;
    Object.assign(rest, { open: bar.open === barId, presentation: undefined, onOpenChange: (o, d) => {
      if (own) own(o, d);
      if (!d.isCanceled) bar.setOpen(o ? barId : (cur) => (cur === barId ? null : cur));
    } });
  }
  // a menu its context trigger opens is Base UI's context-menu kind: native opens it at the finger of a long-press. The
  // trigger is seen in the children, or (inside a component of the app: shadcn's ContextMenuTrigger wraps it) says so
  // as it mounts (`markContext`, before the first paint)
  const [marked, setMarked] = useState(false);
  const context = marked || hasPart(children, MenuContextTrigger);
  const ctx = useSdkRoot(context ? { ...rest, presentation: undefined } : rest, context ? "context-menu" : "menu", { modal: !context },
    { keepMounted: true, parentMenu: parent && parent.kind === "menu" ? parent : null, markContext: context ? undefined : () => setMarked(true) });
  const api = useContext(MenuApi);
  const mine = api || { onAction, onCheckedChange, onValueChange };
  const content = items && !hasPart(children, MenuContent) ? createElement(Fragment, null, children, createElement(MenuContent, null, createElement(MenuItems, { items }))) : children;
  return createElement(MenuApi.Provider, { value: mine }, createElement(SdkRoot, { ctx }, content));
}
/** Whether `children` hold an element of `type` (through fragments and host elements, not other components). */
const hasPart = (children, type) => {
  let found = false;
  const walk = (c) => {
    if (found || c == null || typeof c !== "object") return;
    if (Array.isArray(c)) return c.forEach(walk);
    if (c.type === type) found = true;
    else if (c.type === Fragment || typeof c.type === "string") walk(c.props && c.props.children);
  };
  walk(children);
  return found;
};

function MenuTrigger(props) {
  const bar = useContext(MenubarContext);
  return sdkTrigger(useOverlay("MenuTrigger", props.controller), "menu-trigger", bar ? { role: "menuitem", disabled: bar.disabled || undefined, ...props } : props);
}

/** A long-press (touch) or a pointer's secondary click on the area opens the menu at the finger (Base UI ContextMenu). */
function MenuContextTrigger(props) {
  const ctx = useOverlay("MenuContextTrigger", props.controller);
  const mark = ctx.markContext;
  useLayoutEffect(() => { if (mark) mark(); }, [mark]);
  const { controller, payload, children, ...rest } = props;
  return createElement(BaseContextTrigger, { ...sdkHandlers(rest), "data-slot": "menu-context-trigger", "data-open": flag(ctx.open),
    "data-closed": flag(!ctx.open), "data-disabled": flag(rest.disabled), "data-popup-open": undefined,
    children: typeof children === "function" ? children({ open: ctx.open, disabled: !!rest.disabled }) : children });
}

function MenuContent(props) {
  const ctx = useOverlay("MenuContent");
  const nested = !!ctx.parentMenu;
  return anchoredContent(ctx, "menu", props, {
    role: "menu", side: nested ? "right" : "bottom", align: nested ? "start" : "start", presentation: "popover",
    state: { nested }, own: { "data-nested": flag(nested) },
  });
}
const MenuSubContent = (props) => createElement(MenuContent, props);

/** Closes this menu and the menus it is nested in (an item ran). */
function closeAll(ctx, event, reason = "item-press") {
  for (let m = ctx; m; m = m.parentMenu) m.setOpen(false, reason, event);
}

/** An item element: `role` its native kind; `run(e)` what choosing it does; a returned Promise keeps it pending. */
function useItem(props, role, { checked, closes, run, slot }) {
  const ctx = useOverlay("MenuItem");
  const { label, value, closeOnSelect = closes, disabled, destructive, shortcut, onClick, children, ...rest } = props;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(undefined);
  const state = { highlighted: false, disabled: !!disabled, pending, error, ...(checked === undefined ? {} : { checked }) };
  const kids = typeof children === "function" ? children(state) : children;
  const el = part("div", slot, rest, state, {
    role: role === "checkbox" ? "menuitemcheckbox" : role === "radio" ? "menuitemradio" : "menuitem",
    // shadcn paints the pressed row with :focus. Keep it out of the Tab order.
    tabIndex: disabled ? undefined : -1,
    onPointerDown: (e) => {
      if (disabled || pending || e.defaultPrevented) return;
      e.currentTarget.focus({ preventScroll: true });
    },
    label: label || undefined,
    checked: checked === undefined ? undefined : checked,
    disabled: disabled || undefined,
    "aria-disabled": disabled || pending || undefined,
    "aria-busy": pending || undefined,
    "aria-checked": checked === undefined ? undefined : checked,
    "aria-keyshortcuts": shortcut || undefined,
    "data-disabled": flag(disabled),
    "data-destructive": flag(destructive),
    "data-variant": destructive ? "destructive" : undefined,
    "data-pending": flag(pending),
    "data-checked": checked ? "" : undefined,
    "data-unchecked": checked === false ? "" : undefined,
    children: shortcut ? createElement(Fragment, null, kids, sdkShortcut("menu-shortcut", { children: shortcutText(shortcut) })) : kids,
    onClick: withBaseUI((e) => {
      if (disabled || pending) return;
      if (onClick) onClick(e);
      if (e.baseUIHandlerPrevented || e.defaultPrevented) return;
      let r;
      setError(undefined);
      try { r = run ? run(e) : undefined; } catch (err) { setError(err); return; }
      if (r === false) return; // onSelect prevented it
      if (r && typeof r.then === "function") {
        setPending(true);
        r.then(() => { setPending(false); if (closeOnSelect) closeAll(ctx, e, "item-press"); }, (err) => { setPending(false); setError(err); });
        return;
      }
      if (closeOnSelect) closeAll(ctx, e);
    }),
  });
  return createElement(ItemContext.Provider, { value: { checked: !!checked, disabled: !!disabled } }, el);
}

function MenuItem(props) {
  const api = useContext(MenuApi) || {};
  const { onSelect, ...rest } = props;
  return useItem(rest, "item", {
    closes: true,
    slot: "menu-item",
    run: (e) => {
      const source = e.pointerType || (e.detail === 0 ? "keyboard" : "touch");
      const r = onSelect ? onSelect(e, { source }) : undefined;
      if (e.defaultPrevented) return false;
      const a = api.onAction && props.value !== undefined ? api.onAction(props.value, { event: e, source }) : undefined;
      return r && typeof r.then === "function" ? (a && typeof a.then === "function" ? Promise.all([r, a]) : r) : a;
    },
  });
}

function MenuCheckboxItem(props) {
  const api = useContext(MenuApi) || {};
  const { checked: checkedProp, defaultChecked = false, onCheckedChange, ...rest } = props;
  const [checked, setChecked] = useControlled(checkedProp, defaultChecked, onCheckedChange);
  return useItem(rest, "checkbox", {
    checked: !!checked, closes: false, slot: "menu-checkbox-item",
    run: (e) => {
      if (setChecked(!checked, changeDetails("item-press", e)) && api.onCheckedChange) {
        const d = changeDetails("item-press", e);
        d.value = props.value;
        api.onCheckedChange(!checked, d);
      }
    },
  });
}

function MenuRadioGroup(props) {
  const api = useContext(MenuApi) || {};
  const { value, defaultValue = null, onValueChange, name, children, ...rest } = props;
  const generated = useId();
  const groupName = name ?? generated;
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const set = (v, e) => {
    if (!setValue(v, changeDetails("item-press", e)) || !api.onValueChange) return;
    const d = changeDetails("item-press", e);
    d.group = groupName;
    api.onValueChange(v, d);
  };
  return createElement(RadioContext.Provider, { value: { value: current, set } },
    group("menu-radio-group", { ...rest, children }, { value: current }, {}));
}

function MenuRadioItem(props) {
  const group = useContext(RadioContext);
  const checked = !!group && Object.is(group.value, props.value);
  return useItem(props, "radio", {
    checked, closes: false, slot: "menu-radio-item",
    run: (e) => { if (group && !checked) group.set(props.value, e); },
  });
}

function MenuItemIndicator(props) {
  const { checked, disabled } = useContext(ItemContext);
  const { keepMounted, ...rest } = props;
  if (!checked && !keepMounted) return null;
  return part("span", "menu-item-indicator", rest, { checked, disabled }, { "aria-hidden": true, "data-checked": flag(checked), "data-unchecked": flag(!checked) });
}
const MenuItemIcon = (props) => {
  const { mirror, ...rest } = props;
  return part("span", "menu-item-icon", rest, { mirror: !!mirror }, { "aria-hidden": true, "data-mirror": flag(mirror) });
};
const MenuGroup = (props) => group("menu-group", props, {}, {});
const MenuGroupLabel = (props) => groupLabel("menu-group-label", props, { role: "presentation" });
const MenuSeparator = (props) => part("div", "menu-separator", props, {}, { role: "separator" });
const MenuShortcut = (props) => sdkShortcut("menu-shortcut", props);

function MenuSub(props) {
  const parent = useOverlay("MenuSub");
  const { loop, delay, ...rest } = props;
  const ctx = useSdkRoot(rest, "menu", { modal: false }, { keepMounted: true, parentMenu: parent });
  return createElement(SdkRoot, { ctx }, props.children);
}

function MenuSubTrigger(props) {
  const ctx = useOverlay("MenuSubTrigger");
  const { label, disabled, ...rest } = props;
  return part("div", "menu-trigger", rest, { open: ctx.open, disabled: !!disabled, highlighted: false }, {
    role: "menuitem",
    "aria-haspopup": "menu",
    "aria-expanded": ctx.open,
    $nnTrigger: ctx.id,
    label: label || undefined,
    disabled: disabled || undefined,
    "data-open": flag(ctx.open),
    "data-closed": flag(!ctx.open),
    "data-disabled": flag(disabled),
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) ctx.setOpen(!ctx.open, "trigger-press", e); }),
  });
}

/** A data menu's entries as parts. */
function MenuItems({ items }) {
  return createElement(Fragment, null, (items || []).map((it, i) => {
    if (typeof it === "string") return createElement(MenuItem, { key: i, value: it }, it);
    switch (it.type) {
      case "separator": return createElement(MenuSeparator, { key: i });
      case "group": return createElement(MenuGroup, { key: i }, it.label ? createElement(MenuGroupLabel, null, it.label) : null, createElement(MenuItems, { items: it.items }));
      case "checkbox": return createElement(MenuCheckboxItem, { key: i, value: it.value, checked: it.checked, defaultChecked: it.defaultChecked,
        disabled: it.disabled, closeOnSelect: it.closeOnSelect }, createElement(MenuItemIndicator, null), it.label);
      case "radio-group": return createElement(MenuRadioGroup, { key: i, name: it.name, value: it.value, defaultValue: it.defaultValue },
        it.label ? createElement(MenuGroupLabel, null, it.label) : null,
        it.items.map((r, j) => createElement(MenuRadioItem, { key: j, value: r.value, disabled: r.disabled }, createElement(MenuItemIndicator, null), r.label)));
      case "submenu": return createElement(MenuSub, { key: i }, createElement(MenuSubTrigger, { disabled: it.disabled }, it.label),
        createElement(MenuSubContent, null, createElement(MenuItems, { items: it.items })));
      default: return createElement(MenuItem, { key: i, value: it.value, disabled: it.disabled, destructive: it.destructive, shortcut: it.shortcut,
        closeOnSelect: it.closeOnSelect }, it.label ?? it.value);
    }
  }));
}

named({ Menu, MenuTrigger, MenuContextTrigger, MenuContent, MenuSubContent, MenuItem, MenuCheckboxItem, MenuRadioGroup, MenuRadioItem,
  MenuItemIndicator, MenuItemIcon, MenuGroup, MenuGroupLabel, MenuSeparator, MenuShortcut, MenuSub, MenuSubTrigger, MenuItems });
export { Menu, MenuTrigger, MenuContextTrigger, MenuContent, MenuSubContent, MenuItem, MenuCheckboxItem, MenuRadioGroup, MenuRadioItem,
  MenuItemIndicator, MenuItemIcon, MenuGroup, MenuGroupLabel, MenuSeparator, MenuShortcut, MenuSub, MenuSubTrigger, MenuItems };
export const createMenuController = createController;
