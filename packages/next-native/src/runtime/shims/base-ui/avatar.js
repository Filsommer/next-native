// @base-ui/react/avatar in the islands bundle (SPEC §10.1). Base UI preloads the image with `new window.Image()`, renders
// the Image only once it has loaded and the Fallback until then (after its `delay`). Natively the <img> loads in its own
// view, so the Image renders it out of sight (1 px, transparent, aria-hidden) until native reports its `load` (status
// "loaded"; its `error`, or no src: "error", and it unmounts as Base UI's does), as the UI SDK avatar shim does
// (ui-sdk/avatar.js). onLoadingStatusChange gets each status and the Root's imageLoadingStatus follows (the Fallback's).
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderPart } from "./utils.js";

const AvatarContext = createContext(null);
const HIDDEN = { position: "absolute", width: "1px", height: "1px", opacity: 0, pointerEvents: "none" };

function Root(props) {
  const [status, setStatus] = useState("idle");
  return createElement(AvatarContext.Provider, { value: { status, setStatus } },
    renderPart("span", props, { imageLoadingStatus: status }, {}));
}

function Image(props) {
  const { src, srcSet, onLoadingStatusChange, keepMounted, ...rest } = props;
  const ctx = useContext(AvatarContext);
  const [status, setStatus] = useState("idle");
  const ref = useRef(null);
  const has = !!(src || srcSet);
  useLayoutEffect(() => {
    const el = ref.current;
    setStatus(!has ? "error" : el && el.complete && el.naturalWidth > 0 ? "loaded" : "loading");
  }, [src, srcSet]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (status === "idle") return;
    if (onLoadingStatusChange) onLoadingStatusChange(status);
    if (ctx) ctx.setStatus(status);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => () => ctx && ctx.setStatus("idle"), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!has || status === "error") return null;
  const loaded = status === "loaded";
  return renderPart("img", rest, { imageLoadingStatus: status }, {
    ref, src, srcSet, "aria-hidden": loaded ? undefined : true, style: loaded ? undefined : HIDDEN,
    onLoad: () => setStatus("loaded"),
    onError: () => setStatus("error"),
  });
}

function Fallback(props) {
  const { delay = 0, ...rest } = props;
  const ctx = useContext(AvatarContext);
  const [passed, setPassed] = useState(!(delay > 0));
  useEffect(() => {
    if (!(delay > 0)) return undefined;
    const t = setTimeout(() => setPassed(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  const status = ctx ? ctx.status : "idle";
  if (status === "loaded" || !passed) return null;
  return renderPart("span", rest, { imageLoadingStatus: status }, {});
}

export const Avatar = { Root, Image, Fallback };
export const AvatarRoot = Root, AvatarImage = Image, AvatarFallback = Fallback;
