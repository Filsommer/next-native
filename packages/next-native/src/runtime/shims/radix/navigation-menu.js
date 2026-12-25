// @radix-ui/react-navigation-menu: Radix's parts in the page, where Radix renders them (no portal): the Viewport (or,
// without one, each item's Content) is the app's absolutely positioned markup inside the Root, so the app's wrapper and
// classes place it as in Chrome. What Radix measures in the DOM comes from native layout: the Viewport's
// `--radix-navigation-menu-viewport-width/-height` are the active Content's offset size (a ResizeObserver, as Radix's),
// the Indicator sits under the open item's trigger (its offsetLeft / offsetWidth in the List's track). The Content gets
// Radix's `data-motion` (from-start/-end, to-start/-end between items) and `data-state`; a closing Viewport or Content
// stays until native reports its exit animation ended (Presence). A tap on a trigger toggles its item, another trigger
// switches; a mouse pointer opens an item after `delayDuration` (then at once within `skipDelayDuration`) and closes it
// 150 ms after leaving, as Radix's. Dismissal: the root renders an inline `nn-overlay` without parts whose trigger
// (`$nnTrigger`) is the whole Root, so native's outside press (a tap outside the menu) and Escape / Android's back close
// it; a tap inside the Root that is not on a trigger or in a Content closes it too (Radix's DismissableLayer). A
// Link's click runs onSelect(event), then closes the menu unless prevented (inside a Content); a Link outside any
// Content closes an open menu first (Chrome: the outside press, then the click). Keyboard focus moves
// (Radix's focus group, the focus proxies) are not kept: touch has none.
import { Fragment, createContext, createElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { renderPortal, useOverlayRoot } from "../base-ui/overlay.js";
import { mergeRefs } from "../base-ui/utils.js";
import { flag, names, openState, part, scope } from "./utils.js";

const g = globalThis;
const NavContext = createContext(null);
const ItemContext = createContext(null);
const DismissContext = createContext(null); // the root Content's close (Links inside close the root menu)

const whenMouse = (fn) => (e) => (e && e.pointerType === "mouse" ? fn(e) : undefined);
/** Marks a click as inside the menu (a trigger, a Content, the Viewport): the Root's click handler does not close it. */
// (native's React events are one object per element of the path; their nativeEvent is the path's one DOM event)
const inside = (e) => { if (e && e.nativeEvent) e.nativeEvent.$nnNavInside = true; };
const isInside = (e) => !!(e && e.nativeEvent && e.nativeEvent.$nnNavInside);

/** Radix's useControllableState: onChange only for a change; updaters see the latest value. */
function useValue(prop, defaultValue, onChange) {
  const [inner, setInner] = useState(defaultValue ?? "");
  const value = prop !== undefined ? prop : inner;
  const latest = useRef({ value, controlled: prop !== undefined, onChange });
  latest.current = { value, controlled: prop !== undefined, onChange };
  const set = useCallback((next) => {
    const l = latest.current;
    const v = typeof next === "function" ? next(l.value) : next;
    if (v === l.value) return;
    l.value = v;
    if (!l.controlled) setInner(v);
    if (l.onChange) l.onChange(v);
  }, []);
  return [value, set];
}

/** Radix's usePrevious: the value before the last change. */
function usePrevious(value) {
  const ref = useRef({ value, previous: value });
  return useMemo(() => {
    if (ref.current.value !== value) ref.current = { value, previous: ref.current.value };
    return ref.current.previous;
  }, [value]);
}

/** Radix's Presence on native: mounted while present, then until native reports the exit's animations ended. */
function usePresence(present) {
  const [mounted, setMounted] = useState(present);
  if (present && !mounted) setMounted(true);
  return { mounted: mounted || present, onAnimationsEnd: !present && mounted ? () => setMounted(false) : undefined };
}

/** Radix's useResizeObserver: `onResize` on the next frame after the element's size changes (and once at first). */
function useResizeObserver(el, onResize) {
  const cb = useRef(onResize);
  cb.current = onResize;
  useLayoutEffect(() => {
    if (!el || typeof g.ResizeObserver !== "function") return undefined;
    let frame = 0;
    const ro = new g.ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => cb.current()); });
    ro.observe(el);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [el]);
}

function store(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    get: () => value,
    set(next) { if (next !== value) { value = next; listeners.forEach((l) => l()); } },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  };
}

/** The state a Root or a Sub provides (Radix's NavigationMenuProvider). */
function useProvider(isRoot, value, setValue, orientation, dir, activationMode, handlers) {
  const baseId = useId();
  const previousValue = usePrevious(value);
  const [hasViewport, setHasViewport] = useState(false);
  const shared = useMemo(() => ({ contents: store(new Map()), indicator: store(null), triggers: new Map() }), []);
  const h = useRef(handlers);
  h.current = handlers;
  const stable = useMemo(() => ({
    onTriggerEnter: (v) => h.current.onTriggerEnter && h.current.onTriggerEnter(v),
    onTriggerLeave: () => h.current.onTriggerLeave && h.current.onTriggerLeave(),
    onContentEnter: () => h.current.onContentEnter && h.current.onContentEnter(),
    onContentLeave: () => h.current.onContentLeave && h.current.onContentLeave(),
    onItemSelect: (v) => h.current.onItemSelect(v),
    onItemDismiss: () => setValue(""),
  }), [setValue]);
  return { isRoot, value, previousValue, baseId, orientation, dir, activationMode, hasViewport, setHasViewport, ...shared, ...stable,
    /** The items' values in document order (their triggers'). */
    order() {
      const list = [...shared.triggers].filter(([, r]) => r.current);
      list.sort(([, a], [, b]) => (a.current.compareDocumentPosition(b.current) & 4 ? -1 : 1));
      return list.map(([v]) => v);
    },
  };
}

function Root(props) {
  const { value: valueProp, onValueChange, defaultValue, delayDuration = 200, skipDelayDuration = 300, orientation = "horizontal", dir,
    activationMode = "automatic", children, onClick, ...rest } = props;
  const timers = useRef({ open: 0, close: 0, skip: 0 });
  const [openDelayed, setOpenDelayed] = useState(true);
  const [value, setValue] = useValue(valueProp, defaultValue, (v) => {
    clearTimeout(timers.current.skip);
    if (v !== "") { if (skipDelayDuration > 0) setOpenDelayed(false); } else timers.current.skip = setTimeout(() => setOpenDelayed(true), skipDelayDuration);
    if (onValueChange) onValueChange(v);
  });
  useEffect(() => () => { const t = timers.current; clearTimeout(t.open); clearTimeout(t.close); clearTimeout(t.skip); }, []);
  const automatic = activationMode === "automatic";
  const startClose = () => { clearTimeout(timers.current.close); timers.current.close = setTimeout(() => setValue(""), 150); };
  const nav = useProvider(true, value, setValue, orientation, dir, activationMode, {
    onTriggerEnter(v) {
      if (!automatic) return;
      clearTimeout(timers.current.open);
      if (!openDelayed) { clearTimeout(timers.current.close); setValue(v); }
      else if (value === v) clearTimeout(timers.current.close);
      else timers.current.open = setTimeout(() => { clearTimeout(timers.current.close); setValue(v); }, delayDuration);
    },
    onTriggerLeave() { if (automatic) { clearTimeout(timers.current.open); startClose(); } },
    onContentEnter() { if (automatic) clearTimeout(timers.current.close); },
    onContentLeave() { if (automatic) startClose(); },
    onItemSelect: (v) => setValue((prev) => (prev === v ? "" : v)),
  });
  // native dismisses it: a tap outside the Root (its `$nnTrigger`), Escape, Android's back
  const overlay = useOverlayRoot({ open: value !== "", onOpenChange: (open) => { if (!open) setValue(""); }, modal: false }, "popover");
  return createElement(NavContext.Provider, { value: nav }, part("nav", { ...rest, children: createElement(Fragment, null, children, renderPortal(overlay, {})) }, {
    "aria-label": "Main", "data-orientation": orientation, dir, $nnTrigger: overlay.id,
    onClick: (e) => {
      if (onClick) onClick(e);
      if (value !== "" && !isInside(e)) setValue(""); // Radix's DismissableLayer: a press in the Root outside the menu
    },
  }));
}

function Sub(props) {
  const parent = useContext(NavContext);
  const { value: valueProp, onValueChange, defaultValue, orientation = "horizontal", activationMode, disableToggle = true, ...rest } = props;
  const [value, setValue] = useValue(valueProp, defaultValue, onValueChange);
  const mode = activationMode ?? (parent ? parent.activationMode : "automatic");
  const nav = useProvider(false, value, setValue, orientation, parent && parent.dir, mode, {
    onTriggerEnter: (v) => { if (mode === "automatic") setValue(v); },
    onItemSelect: (v) => setValue((prev) => (disableToggle || prev !== v ? v : "")),
  });
  return createElement(NavContext.Provider, { value: nav }, part("div", rest, { "data-orientation": orientation }));
}

function List(props) {
  const nav = useContext(NavContext);
  const indicator = useSyncExternalStore(nav.indicator.subscribe, nav.indicator.get);
  const [track, setTrack] = useState(null);
  const list = part("ul", props, { "data-orientation": nav.orientation });
  return createElement("div", { style: { position: "relative" }, ref: setTrack }, list,
    indicator ? createElement(IndicatorImpl, { ...indicator, track, key: "indicator" }) : null);
}

function Item(props) {
  const nav = useContext(NavContext);
  const { value: valueProp, ...rest } = props;
  const auto = useId();
  const value = valueProp || auto;
  const triggerRef = useRef(null);
  useLayoutEffect(() => {
    nav.triggers.set(value, triggerRef);
    return () => { if (nav.triggers.get(value) === triggerRef) nav.triggers.delete(value); };
  }, [nav.triggers, value]);
  return createElement(ItemContext.Provider, { value: { value, triggerRef } }, part("li", rest, {}));
}

function Trigger(props) {
  const nav = useContext(NavContext);
  const item = useContext(ItemContext);
  const { disabled, ...rest } = props;
  const open = item.value === nav.value;
  const pointerOpened = useRef(false);
  const clickClosed = useRef(false);
  return part("button", rest, {
    id: `${nav.baseId}-trigger-${item.value}`, ref: item.triggerRef, disabled: disabled || undefined, "data-disabled": flag(disabled),
    "data-state": openState(open), "aria-expanded": open, "aria-controls": open ? `${nav.baseId}-content-${item.value}` : undefined,
    onPointerEnter: () => { clickClosed.current = false; },
    onPointerMove: whenMouse(() => {
      if (disabled || clickClosed.current || pointerOpened.current) return;
      nav.onTriggerEnter(item.value);
      pointerOpened.current = true;
    }),
    onPointerLeave: whenMouse(() => { if (!disabled) { nav.onTriggerLeave(); pointerOpened.current = false; } }),
    onClick: (e) => {
      inside(e);
      if (disabled || e.baseUIHandlerPrevented) return;
      nav.onItemSelect(item.value);
      clickClosed.current = open;
    },
  });
}

function Link(props) {
  const nav = useContext(NavContext);
  const dismiss = useContext(DismissContext);
  const { active, onSelect, onClick, ...rest } = props;
  return part("a", rest, {
    "data-active": flag(active), "aria-current": active ? "page" : undefined,
    // Radix runs it whatever the app's onClick did (next/link prevents the default: client navigation)
    onClick: (e) => {
      // outside any Content: Radix's DismissableLayer closes the open menu on the press, before the click
      if (!dismiss && nav && nav.isRoot && nav.value !== "") { inside(e); nav.onItemDismiss(); }
      if (onClick) onClick(e);
      const select = typeof g.CustomEvent === "function" ? new g.CustomEvent("navigationMenu.linkSelect", { bubbles: true, cancelable: true })
        : { type: "navigationMenu.linkSelect", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      if (onSelect) onSelect(select);
      if (!select.defaultPrevented && !e.metaKey && dismiss) dismiss();
    },
  });
}

/** A Content's element (Radix's NavigationMenuContentImpl): ids, data-motion, data-orientation; Links in a root one close it. */
function ContentImpl({ value, nav, ...props }) {
  const parentDismiss = useContext(DismissContext);
  const prevMotion = useRef(null);
  const motion = useMemo(() => {
    const values = nav.order();
    if (nav.dir === "rtl") values.reverse();
    const index = values.indexOf(nav.value), prevIndex = values.indexOf(nav.previousValue);
    const isSelected = value === nav.value, wasSelected = prevIndex === values.indexOf(value);
    if (!isSelected && !wasSelected) return prevMotion.current;
    let attr = null;
    if (index !== prevIndex) {
      if (isSelected && prevIndex !== -1) attr = index > prevIndex ? "from-end" : "from-start";
      else if (wasSelected && index !== -1) attr = index > prevIndex ? "to-start" : "to-end";
    }
    prevMotion.current = attr;
    return attr;
  }, [nav.previousValue, nav.value, nav.dir, value]);
  const { onClick, ...rest } = props;
  const el = part("div", rest, {
    id: `${nav.baseId}-content-${value}`, "aria-labelledby": `${nav.baseId}-trigger-${value}`, "data-motion": motion ?? undefined,
    "data-orientation": nav.orientation,
    onClick: (e) => { inside(e); if (onClick) onClick(e); },
  });
  return createElement(DismissContext.Provider, { value: nav.isRoot ? nav.onItemDismiss : parentDismiss }, el);
}

function Content(props) {
  const nav = useContext(NavContext);
  const item = useContext(ItemContext);
  const { forceMount, ...rest } = props;
  const open = item.value === nav.value;
  const presence = usePresence(open);
  // with a Viewport, the Viewport renders it (Radix's ViewportContentMounter)
  useLayoutEffect(() => {
    if (!nav.hasViewport) return;
    const map = new Map(nav.contents.get());
    map.set(item.value, { ...props });
    nav.contents.set(map);
  });
  useLayoutEffect(() => () => {
    const map = nav.contents.get();
    if (map.has(item.value)) { const next = new Map(map); next.delete(item.value); nav.contents.set(next); }
  }, [nav.contents, item.value]);
  if (nav.hasViewport || (!presence.mounted && !forceMount)) return null;
  const { style, onPointerEnter, onPointerLeave, ...own } = rest;
  return createElement(ContentImpl, {
    value: item.value, nav, "data-state": openState(open), ...own,
    style: { pointerEvents: !open && nav.isRoot ? "none" : undefined, ...style },
    onPointerEnter: (e) => { if (onPointerEnter) onPointerEnter(e); nav.onContentEnter(); },
    onPointerLeave: whenMouse((e) => { if (onPointerLeave) onPointerLeave(e); nav.onContentLeave(); }),
    onAnimationsEnd: presence.onAnimationsEnd,
  });
}

function ViewportItem({ value, nav, isActive, onActive, props }) {
  const { forceMount, ...rest } = props;
  const presence = usePresence(isActive);
  const ref = useCallback((el) => { if (isActive && el) onActive(el); }, [isActive, onActive]);
  if (!presence.mounted && !forceMount) return null;
  return createElement(ContentImpl, { value, nav, "data-state": openState(value === nav.value), ...rest, ref: rest.ref ? mergeRefs(rest.ref, ref) : ref,
    onAnimationsEnd: presence.onAnimationsEnd });
}

function Viewport(props) {
  const nav = useContext(NavContext);
  const { forceMount, children, style, onPointerEnter, onPointerLeave, onClick, ...rest } = props;
  const open = !!nav.value;
  const presence = usePresence(open);
  const contents = useSyncExternalStore(nav.contents.subscribe, nav.contents.get);
  const [content, setContent] = useState(null);
  const [size, setSize] = useState(null);
  useLayoutEffect(() => { nav.setHasViewport(true); return () => nav.setHasViewport(false); }, [nav.setHasViewport]);
  // Radix: the content's offset size. Native lays a block holding a `display: grid` list out at most as tall as a
  // fixed-height parent (the viewport at the previous item's height), where Chrome keeps its own height: its extent
  // (scrollHeight + borders) is that height (radix-last-primitives §4; in Chrome both are equal)
  useResizeObserver(content, () => {
    if (content) setSize({ width: content.offsetWidth, height: Math.max(content.offsetHeight, content.scrollHeight + content.offsetHeight - content.clientHeight) });
  });
  if (!presence.mounted && !forceMount) return null;
  const active = open ? nav.value : nav.previousValue;
  const items = [...contents].map(([value, p]) =>
    createElement(ViewportItem, { key: value, value, nav, isActive: active === value, onActive: setContent, props: p }));
  return part("div", { ...rest, children: createElement(Fragment, null, children, items) }, {
    "data-state": openState(open), "data-orientation": nav.orientation,
    style: {
      pointerEvents: !open && nav.isRoot ? "none" : undefined,
      "--radix-navigation-menu-viewport-width": size ? size.width + "px" : undefined,
      "--radix-navigation-menu-viewport-height": size ? size.height + "px" : undefined,
      ...style,
    },
    onPointerEnter: (e) => { if (onPointerEnter) onPointerEnter(e); nav.onContentEnter(); },
    onPointerLeave: whenMouse((e) => { if (onPointerLeave) onPointerLeave(e); nav.onContentLeave(); }),
    onClick: (e) => { inside(e); if (onClick) onClick(e); },
    onAnimationsEnd: presence.onAnimationsEnd,
  });
}

/** Indicator: rendered by the List in its track (Radix portals it there). */
function Indicator(props) {
  const nav = useContext(NavContext);
  useLayoutEffect(() => { nav.indicator.set({ props, nav }); });
  useLayoutEffect(() => () => nav.indicator.set(null), [nav.indicator]);
  return null;
}

function IndicatorImpl({ props, nav, track }) {
  const { forceMount, style, ...rest } = props;
  const visible = !!nav.value;
  const presence = usePresence(visible);
  const [trigger, setTrigger] = useState(null);
  const [position, setPosition] = useState(null);
  const horizontal = nav.orientation === "horizontal";
  useEffect(() => { const r = nav.triggers.get(nav.value); if (r && r.current) setTrigger(r.current); }, [nav.value, nav.triggers]);
  const measure = () => {
    if (trigger) setPosition({ size: horizontal ? trigger.offsetWidth : trigger.offsetHeight, offset: horizontal ? trigger.offsetLeft : trigger.offsetTop });
  };
  useResizeObserver(trigger, measure);
  useResizeObserver(track, measure);
  useLayoutEffect(measure, [trigger]); // a switch to a trigger of the same size reports no resize
  if ((!presence.mounted && !forceMount) || !position) return null;
  return part("div", rest, {
    "aria-hidden": true, "data-state": visible ? "visible" : "hidden", "data-orientation": nav.orientation,
    onAnimationsEnd: presence.onAnimationsEnd,
    style: {
      position: "absolute",
      ...(horizontal
        ? { left: 0, width: position.size + "px", transform: `translateX(${position.offset}px)`, "--radix-navigation-menu-indicator-translate-x": `${position.offset}px` }
        : { top: 0, height: position.size + "px", transform: `translateY(${position.offset}px)`, "--radix-navigation-menu-indicator-translate-y": `${position.offset}px` }),
      ...style,
    },
  });
}

const parts = names("NavigationMenu", { Root, Sub, List, Item, Trigger, Link, Indicator, Content, Viewport });
export const { NavigationMenu, NavigationMenuSub, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuLink,
  NavigationMenuIndicator, NavigationMenuContent, NavigationMenuViewport } = parts;
export { Root, Sub, List, Item, Trigger, Link, Indicator, Content, Viewport };
export const createNavigationMenuScope = scope();
