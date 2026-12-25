// @ui-sdk/react/scroll-area: the viewport is a native scroll view (`overflow: auto`) with the system's scroll
// indicators, so ScrollAreaScrollbar, ScrollAreaThumb and ScrollAreaCorner render nothing (a horizontal Scrollbar still
// lets the content grow wider than the viewport, as UI SDK's). The root, viewport and content carry UI SDK's
// data-overflow-x / -y, data-at-start / -end (and per axis) and data-scrolling, from the viewport's scroll events and
// sizes (a ResizeObserver). `stickToEnd` keeps a viewport scrolled to the end at its end as the content grows (chats)
// until the user scrolls away; ScrollAreaScrollToEnd shows (data-visible) while it is not at the end and scrolls there.
// `controller` (createScrollAreaController()): scrollToEnd / scrollToStart / isAtEnd / isAtStart / isSticking. Not kept:
// data-hovering, `type` / `scrollHideDelay` (the system indicators decide).
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createControlController, flag, named, part, useController } from "./utils.js";

const g = globalThis;
const AreaContext = createContext(null);
const FLAGS = ["overflowX", "overflowY", "atXStart", "atXEnd", "atYStart", "atYEnd", "scrolling"];
const INITIAL = { overflowX: false, overflowY: false, atXStart: true, atXEnd: true, atYStart: true, atYEnd: true, scrolling: false };

const mainX = (s) => s.overflowX && !s.overflowY;
function areaState(s, sticking) {
  const x = mainX(s);
  return { overflowX: s.overflowX, overflowY: s.overflowY, atStart: x ? s.atXStart : s.atYStart, atEnd: x ? s.atXEnd : s.atYEnd,
    scrolling: s.scrolling, hovering: false, sticking };
}
const overflowAttrs = (s) => ({ "data-overflow-x": flag(s.overflowX), "data-overflow-y": flag(s.overflowY) });
const scrollAttrs = (s, a) => ({
  "data-at-start": flag(a.atStart), "data-at-end": flag(a.atEnd), "data-at-x-start": flag(s.atXStart), "data-at-x-end": flag(s.atXEnd),
  "data-at-y-start": flag(s.atYStart), "data-at-y-end": flag(s.atYEnd), "data-scrolling": flag(s.scrolling), "data-sticking": flag(a.sticking),
});

function ScrollArea(props) {
  const { type, scrollHideDelay, stickToEnd = false, controller, debug, ...rest } = props;
  const [s, setS] = useState(INITIAL);
  const [scrollbarsX, setScrollbarsX] = useState(0);
  const viewport = useRef(null);
  const sticking = useRef(stickToEnd);
  if (!stickToEnd) sticking.current = false;
  const update = (next) => setS((old) => (FLAGS.every((k) => old[k] === next[k]) ? old : next));
  const a = areaState(s, stickToEnd && sticking.current);
  useController(controller, {
    scrollToEnd: (o) => { if (stickToEnd) sticking.current = true; toEnd(viewport.current, o && o.behavior); },
    scrollToStart: (o) => { sticking.current = false; const el = viewport.current; if (el) el.scrollTo({ left: 0, top: 0, behavior: o && o.behavior }); },
    isAtEnd: () => a.atEnd, isAtStart: () => a.atStart, isSticking: () => a.sticking,
  }, "ScrollArea");
  const ctx = { s, a, update, viewport, stickToEnd, sticking, scrollbarsX, setScrollbarsX };
  return createElement(AreaContext.Provider, { value: ctx }, part("div", "scroll-area", rest, a, {
    ...overflowAttrs(s), ...scrollAttrs(s, a), style: { position: "relative" },
  }));
}

function read(el, scrolling) {
  const sx = Math.abs(el.scrollLeft || 0), sy = el.scrollTop || 0, cw = el.clientWidth || 0, ch = el.clientHeight || 0;
  const w = el.scrollWidth || 0, h = el.scrollHeight || 0;
  return { overflowX: w > cw + 1, overflowY: h > ch + 1, atXStart: sx <= 1, atXEnd: sx + cw >= w - 1, atYStart: sy <= 1, atYEnd: sy + ch >= h - 1, scrolling };
}

const toEnd = (el, behavior) => {
  if (!el) return;
  const x = el.scrollWidth > el.clientWidth + 1 && !(el.scrollHeight > el.clientHeight + 1);
  el.scrollTo(x ? { left: el.scrollWidth, behavior } : { top: el.scrollHeight, behavior });
};

function ScrollAreaViewport(props) {
  const c = useContext(AreaContext);
  const timer = useRef(0);
  const measure = useRef(null);
  measure.current = (scrolling) => {
    const el = c && c.viewport.current;
    if (!el) return;
    if (c.stickToEnd && c.sticking.current && !scrolling) toEnd(el, "auto");
    const next = read(el, scrolling);
    if (c.stickToEnd && scrolling) c.sticking.current = mainX(next) ? next.atXEnd : next.atYEnd;
    c.update(next);
  };
  useLayoutEffect(() => measure.current(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = c && c.viewport.current;
    if (!el || typeof g.ResizeObserver !== "function") return undefined;
    const ro = new g.ResizeObserver(() => measure.current(false));
    ro.observe(el);
    const content = el.firstElementChild || (el.children && el.children[0]);
    if (content) ro.observe(content);
    return () => { ro.disconnect(); clearTimeout(timer.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return part("div", "scroll-area-viewport", props, {}, { style: { overflow: "auto" } });
  return part("div", "scroll-area-viewport", props, c.a, {
    ref: c.viewport, ...overflowAttrs(c.s), ...scrollAttrs(c.s, c.a), style: { overflow: "auto" },
    onScroll: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => measure.current(false), 150);
      measure.current(true);
    },
  });
}

function ScrollAreaContent(props) {
  const c = useContext(AreaContext);
  if (!c) return part("div", "scroll-area-content", props, {}, {});
  return part("div", "scroll-area-content", props, c.a, {
    ...overflowAttrs(c.s), ...scrollAttrs(c.s, c.a), style: c.scrollbarsX > 0 ? { minWidth: "fit-content" } : undefined,
  });
}

/** A horizontal scrollbar lets the content grow wider than the viewport; the system draws the indicators. */
function ScrollAreaScrollbar(props) {
  const c = useContext(AreaContext);
  const x = props.orientation === "horizontal";
  const set = c && c.setScrollbarsX;
  useLayoutEffect(() => {
    if (!set || !x) return undefined;
    set((n) => n + 1);
    return () => set((n) => n - 1);
  }, [set, x]);
  return null;
}

const ScrollAreaThumb = () => null;
const ScrollAreaCorner = () => null;

function ScrollAreaScrollToEnd(props) {
  const c = useContext(AreaContext);
  const visible = !!c && !c.a.atEnd && !c.a.sticking;
  return part("button", "scroll-area-scroll-to-end", props, { visible }, {
    type: "button", "data-visible": flag(visible), inert: visible ? undefined : true,
    onClick: (e) => {
      if (e && e.preventDefault) e.preventDefault();
      if (c) { c.sticking.current = c.stickToEnd; toEnd(c.viewport.current, "smooth"); }
    },
  });
}

named({ ScrollArea, ScrollAreaContent, ScrollAreaCorner, ScrollAreaScrollToEnd, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport });
export { ScrollArea, ScrollAreaContent, ScrollAreaCorner, ScrollAreaScrollToEnd, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport };
export const createScrollAreaController = createControlController;
