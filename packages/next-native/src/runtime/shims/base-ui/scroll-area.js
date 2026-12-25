// @base-ui/react/scroll-area: the viewport is a native scroll view (`overflow: auto`) with the system's scroll
// indicators, so Scrollbar, Thumb and Corner render nothing.
import { renderPart } from "./utils.js";

const Root = (props) => renderPart("div", props, { scrolling: false }, { role: "presentation" });
const Viewport = (props) => renderPart("div", props, {}, { style: { overflowX: "auto", overflowY: "auto" } });
const Content = (props) => renderPart("div", props, {}, { role: "presentation" });
const Scrollbar = () => null;
const Thumb = () => null;
const Corner = () => null;

export const ScrollArea = { Root, Viewport, Content, Scrollbar, Thumb, Corner };
export { Root as ScrollAreaRoot, Viewport as ScrollAreaViewport, Content as ScrollAreaContent, Scrollbar as ScrollAreaScrollbar,
  Thumb as ScrollAreaThumb, Corner as ScrollAreaCorner };
