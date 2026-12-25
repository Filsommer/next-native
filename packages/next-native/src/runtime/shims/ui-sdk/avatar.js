// @ui-sdk/react/avatar: AvatarImage is a native <img>, out of sight (1 px, transparent) until native reports its
// `load` (status loaded; `error` or no src: error), so AvatarFallback shows while there is no loaded image (after its
// `delay`); data-loading-status on every part, onLoadingStatusChange(status, details) with UI SDK's reasons
// (image-load, image-error, src-change).
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { changeDetails, named, part } from "./utils.js";

const AvatarContext = createContext(null);
const HIDDEN = { position: "absolute", width: "1px", height: "1px", opacity: 0, pointerEvents: "none" };

function Avatar(props) {
  const { onLoadingStatusChange, debug, ...rest } = props;
  const [status, setStatus] = useState("idle");
  const latest = useRef(onLoadingStatusChange);
  latest.current = onLoadingStatusChange;
  const current = useRef(status);
  const [report] = useState(() => (next, reason, event) => {
    if (current.current === next) return;
    current.current = next;
    setStatus(next);
    if (latest.current) latest.current(next, changeDetails(reason, event));
  });
  const state = { loadingStatus: status };
  return createElement(AvatarContext.Provider, { value: { status, report } },
    part("span", "avatar", rest, state, { "data-loading-status": status }));
}

function AvatarImage(props) {
  const a = useContext(AvatarContext) || { status: "idle", report: () => {} };
  const { src, srcSet, onLoad, onError, ...rest } = props;
  const ref = useRef(null);
  const has = !!(src || srcSet);
  useLayoutEffect(() => {
    if (!has) { a.report("error", "image-error"); return undefined; }
    const el = ref.current;
    if (el && el.complete && el.naturalWidth > 0) a.report("loaded", "image-load");
    else if (a.status !== "loaded") a.report("loading", "src-change");
    return undefined;
  }, [src, srcSet]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => () => a.report("idle", "src-change"), []); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = a.status === "loaded";
  return part("img", "avatar-image", rest, { loadingStatus: a.status }, {
    ref, src, srcSet, "data-loading-status": a.status, "aria-hidden": loaded ? undefined : true, style: loaded ? undefined : HIDDEN,
    onLoad: (e) => { a.report("loaded", "image-load", e); if (onLoad) onLoad(e); },
    onError: (e) => { a.report("error", "image-error", e); if (onError) onError(e); },
  });
}

function AvatarFallback(props) {
  const a = useContext(AvatarContext) || { status: "idle" };
  const { delay = 0, ...rest } = props;
  const [elapsed, setElapsed] = useState(!(delay > 0));
  useEffect(() => {
    if (!(delay > 0)) return undefined;
    const t = setTimeout(() => setElapsed(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  if (a.status === "loaded" || !elapsed) return null;
  return part("span", "avatar-fallback", rest, { loadingStatus: a.status }, { "data-loading-status": a.status });
}

named({ Avatar, AvatarFallback, AvatarImage });
export { Avatar, AvatarFallback, AvatarImage };
