// @radix-ui/react-scroll-area: the viewport is a native scroll view along the axes that have a Scrollbar (Radix:
// `overflow: scroll` there, `hidden` elsewhere) with the system's scroll indicators, so Scrollbar, Thumb and Corner
// render nothing. The viewport's content wrapper is Radix's Content; 1.4's `disableImplicitContentElement` leaves it to
// the app (`<Viewport disableImplicitContentElement><Content>`). Radix sizes it `min-width: 100%; display: table` (an
// auto-width table: shrink-to-fit, at least the viewport); the shim gives the same width as a block, `width:
// fit-content`, because the runtimes do not wrap a table's block children in anonymous cells (CSS 2 §17.2.1) and
// dropped the content.
import { createContext, createElement, useContext, useLayoutEffect, useState } from "react";
import { names, part, scope } from "./utils.js";

const AxesContext = createContext(null);

function Root(props) {
  const { type, scrollHideDelay, dir, style, ...rest } = props;
  const [axes, setAxes] = useState({ x: 0, y: 0 });
  const vars = { position: "relative", "--radix-scroll-area-corner-width": "0px", "--radix-scroll-area-corner-height": "0px" };
  return createElement(AxesContext.Provider, { value: { axes, setAxes } }, part("div", { ...rest, style: style ? { ...vars, ...style } : vars }, { dir }));
}

function Viewport(props) {
  const { axes } = useContext(AxesContext) || { axes: { x: 0, y: 0 } };
  const { children, nonce, style, disableImplicitContentElement, ...rest } = props;
  const overflow = { overflowX: axes.x ? "auto" : "hidden", overflowY: axes.y ? "auto" : "hidden" };
  return part("div", { ...rest, style: style ? { ...overflow, ...style } : overflow,
    children: disableImplicitContentElement ? children : createElement(Content, null, children) }, { "data-radix-scroll-area-viewport": "" });
}

function Content(props) {
  const { style, ...rest } = props;
  return part("div", { ...rest, style: { minWidth: "100%", width: "fit-content", ...style } });
}

/** A Scrollbar enables scrolling along its axis while mounted. */
function Scrollbar(props) {
  const ctx = useContext(AxesContext);
  const axis = props.orientation === "horizontal" ? "x" : "y";
  useLayoutEffect(() => {
    if (!ctx) return undefined;
    ctx.setAxes((a) => ({ ...a, [axis]: a[axis] + 1 }));
    return () => ctx.setAxes((a) => ({ ...a, [axis]: a[axis] - 1 }));
  }, [axis]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export const { Thumb, Corner, ScrollArea, ScrollAreaViewport, ScrollAreaContent, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaCorner } = names("ScrollArea", {
  Root, Viewport, Content, Scrollbar, Thumb: () => null, Corner: () => null,
});
export { Root, Viewport, Content, Scrollbar };
export const createScrollAreaScope = scope();
