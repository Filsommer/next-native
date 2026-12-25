// @ui-sdk/react/navigation-menu: a row of triggers and links whose open item's content is a popup anchored to that
// item's trigger (SPEC §10.1, as the Base UI NavigationMenu shim): inside the app's NavigationMenuViewport when there
// is one, else the content itself is the popup. A tap on a trigger opens its item (another trigger switches, the same
// one or a tap outside closes), as a touch does on the web; hover intent needs a pointer. The content renders nothing
// in its item: it hands its props to the viewport (a small store, so the viewport re-renders alone).
import { Fragment, createContext, createElement, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SdkRoot, anchoredContent, createController, useOverlay, useSdkRoot } from "./overlay.js";
import { changeDetails, flag, named, openAttrs, part, useControlled, withBaseUI } from "./utils.js";

const RootContext = createContext(null);
const ItemContext = createContext(null);
const useRoot = (name) => {
  const ctx = useContext(RootContext);
  if (!ctx) throw new Error(`UI SDK: <${name}> must be used within <NavigationMenu>`);
  return ctx;
};

/** `onResize` on the next frame after the element's size changes, and once at first (as the Radix shim's). */
function useResizeObserver(el, onResize) {
  const cb = useRef(onResize);
  cb.current = onResize;
  useLayoutEffect(() => {
    if (!el || typeof globalThis.ResizeObserver !== "function") return undefined;
    let frame = 0;
    const ro = new globalThis.ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => cb.current()); });
    ro.observe(el);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [el]);
}

function contentStore() {
  let content = null, explicit = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach((l) => l());
  return {
    get: () => content,
    set(next) { if (next !== content) { content = next; emit(); } },
    explicit: () => explicit > 0,
    addViewport() { explicit++; emit(); return () => { explicit--; emit(); }; },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
  };
}

function NavigationMenu(props) {
  const { value: valueProp, defaultValue = null, onValueChange, orientation = "horizontal", delay, closeDelay, openOnHover,
    closeOnSelect = true, onOpenChangeComplete, controller, container, debug, children, ...rest } = props;
  const [value, setValue] = useControlled(valueProp, defaultValue, onValueChange);
  const open = value != null;
  const overlay = useSdkRoot({ open, onOpenChange: (o, d) => { if (!o) setValue(null, d); }, onOpenChangeComplete, controller }, "popover", { modal: false });
  const store = useMemo(contentStore, []);
  const explicit = useSyncExternalStore(store.subscribe, store.explicit);
  const nested = useContext(RootContext) !== null;
  const ctx = { value, setValue, orientation, store, overlay, closeOnSelect };
  return createElement(RootContext.Provider, { value: ctx }, createElement(SdkRoot, { ctx: overlay },
    part(nested ? "div" : "nav", "navigation-menu", { ...rest, children: createElement(Fragment, null, children, explicit ? null : createElement(Viewport, { implicit: true })) },
      { value, open, orientation, nested }, { "data-orientation": orientation, "data-nested": flag(nested) })));
}

const NavigationMenuList = (props) => {
  const root = useRoot("NavigationMenuList");
  return part("ul", "navigation-menu-list", props, { open: root.value != null, orientation: root.orientation }, { "data-orientation": root.orientation });
};

function NavigationMenuItem(props) {
  const root = useRoot("NavigationMenuItem");
  const { value: valueProp, ...rest } = props;
  const auto = useId();
  const value = valueProp ?? auto;
  const open = root.value != null && root.value === value;
  return createElement(ItemContext.Provider, { value }, part("li", "navigation-menu-item", rest, { open }, openAttrs(open)));
}

function NavigationMenuTrigger(props) {
  const root = useRoot("NavigationMenuTrigger");
  const value = useContext(ItemContext);
  const { disabled, ...rest } = props;
  const open = root.value != null && root.value === value;
  return part("button", "navigation-menu-trigger", rest, { open, disabled: !!disabled }, {
    type: "button",
    disabled: disabled || undefined,
    "aria-expanded": open,
    ...openAttrs(open),
    "data-disabled": flag(disabled),
    $nnTrigger: open ? root.overlay.id : undefined, // native anchors the popup to the open item's trigger
    $nnPart: "trigger",
    onClick: withBaseUI((e) => {
      if (disabled || e.baseUIHandlerPrevented) return;
      root.setValue(open ? null : value, changeDetails("trigger-press", e));
    }),
  });
}

function NavigationMenuContent(props) {
  const root = useRoot("NavigationMenuContent");
  const value = useContext(ItemContext);
  const active = root.value != null && root.value === value;
  useLayoutEffect(() => { if (active) root.store.set({ value, props }); });
  return null;
}

/** The popup: the app's viewport (`implicit`: none, the content is the popup) with the open item's content. */
function Viewport(props) {
  const root = useRoot("NavigationMenuViewport");
  const overlay = useOverlay("NavigationMenuViewport");
  const { implicit, ...rest } = props;
  useLayoutEffect(() => (implicit ? undefined : root.store.addViewport()), [implicit]);
  const content = useSyncExternalStore(root.store.subscribe, root.store.get);
  const open = !!content && root.value === content.value;
  const [el, setEl] = useState(null);
  const [size, setSize] = useState(null);
  useResizeObserver(implicit ? null : el, () => { if (el) setSize({ width: el.offsetWidth, height: el.offsetHeight }); });
  const state = { open, orientation: root.orientation, motion: null };
  if (implicit) {
    if (!content) return null;
    return anchoredContent(overlay, "navigation-menu", content.props, { role: undefined, align: "start", state, own: { "data-orientation": root.orientation } });
  }
  const { side, align = "start", sideOffset, alignOffset, collisionPadding, arrowPadding, ...own } = rest;
  const inner = content ? part("div", "navigation-menu-content", content.props, state, { "data-orientation": root.orientation, ...openAttrs(open), ref: setEl }) : null;
  return anchoredContent(overlay, "navigation-menu", { side, align, sideOffset, alignOffset, collisionPadding, arrowPadding, ...own, children: inner },
    { role: undefined, align: "start", state, own: { "data-slot": "navigation-menu-viewport", "data-orientation": root.orientation,
      // UI SDK sizes the viewport to the open content: web.css's width / height read these
      style: size ? { "--viewport-width": size.width + "px", "--viewport-height": size.height + "px" } : undefined } });
}
const NavigationMenuViewport = (props) => createElement(Viewport, props);

function NavigationMenuLink(props) {
  const root = useRoot("NavigationMenuLink");
  const { current, closeOnSelect = root.closeOnSelect, onClick, ...rest } = props;
  return part("a", "navigation-menu-link", rest, { current: !!current }, {
    "aria-current": current ? "page" : undefined,
    "data-current": flag(current),
    onClick: withBaseUI((e) => {
      if (onClick) onClick(e);
      if (closeOnSelect && !e.baseUIHandlerPrevented && !e.defaultPrevented) root.setValue(null, changeDetails("link-press", e));
    }),
  });
}
const NavigationMenuLinkIcon = (props) => {
  const { mirror, ...rest } = props;
  return part("span", "navigation-menu-link-icon", rest, { mirror: !!mirror }, { "aria-hidden": true, "data-mirror": flag(mirror) });
};
function NavigationMenuIndicator(props) {
  const root = useRoot("NavigationMenuIndicator");
  const { followHover, ...rest } = props;
  const open = root.value != null;
  return part("div", "navigation-menu-indicator", rest, { open, orientation: root.orientation }, {
    "aria-hidden": true, "data-orientation": root.orientation, ...openAttrs(open), "data-visible": flag(open),
  });
}

named({ NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuContent, NavigationMenuViewport,
  NavigationMenuLink, NavigationMenuLinkIcon, NavigationMenuIndicator });
export { NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuContent, NavigationMenuViewport,
  NavigationMenuLink, NavigationMenuLinkIcon, NavigationMenuIndicator };
export const createNavigationMenuController = createController;
