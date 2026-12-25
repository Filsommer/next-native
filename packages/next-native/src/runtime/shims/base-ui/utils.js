// Shared pieces of the @base-ui/react shims (SPEC §10.1): Base UI's part conventions without a DOM.
//   * `render` prop (an element to clone, or `(props, state) => element`), `className`/`style` as functions of state;
//   * state → data-* attributes (`data-open`, `data-checked`…), which shadcn's variants style;
//   * controlled/uncontrolled values and Base UI's change event details (`reason`, `cancel()`).
import { cloneElement, createContext, createElement, isValidElement, useCallback, useContext, useId, useRef, useState } from "react";

const dev = process.env.NODE_ENV !== "production";
const warned = new Set();

/** Dev: one console warning per approximation (shown in the dev overlay's log and `next-native logs`). */
export function approximate(key, message) {
  if (!dev || warned.has(key)) return;
  warned.add(key);
  console.warn(`next-native: ${message} (Base UI shim, SPEC §10.1)`);
}

const isHandler = (k, v) => typeof v === "function" && k.length > 2 && k[0] === "o" && k[1] === "n" && k[2] >= "A" && k[2] <= "Z";

/** Base UI's mergeProps: rightmost wins, except className (joined), style (merged) and handlers (rightmost first). */
export function mergeProps(...list) {
  const out = {};
  for (const p of list) {
    if (!p) continue;
    for (const k in p) {
      const v = p[k];
      const prev = out[k];
      if (k === "className" && typeof prev === "string" && typeof v === "string") out[k] = v + " " + prev;
      else if (k === "style" && prev && v && typeof prev === "object" && typeof v === "object") out[k] = { ...prev, ...v };
      else if (isHandler(k, v) && typeof prev === "function") {
        out[k] = (...args) => {
          v(...args);
          const e = args[0];
          if (!(e && e.baseUIHandlerPrevented)) prev(...args);
        };
      } else if (k === "ref" && prev && v) out[k] = mergeRefs(prev, v);
      else if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

export function mergeRefs(...refs) {
  return (value) => {
    for (const r of refs) {
      if (typeof r === "function") r(value);
      else if (r) r.current = value;
    }
  };
}

/** `data-*` attributes of a state object: true → "", strings and numbers as they are, false/null → absent. */
export function stateAttributes(state, mapping) {
  const out = {};
  if (!state) return out;
  for (const k in state) {
    const custom = mapping && mapping[k];
    if (custom) { Object.assign(out, custom(state[k]) || {}); continue; }
    if (custom === null) continue;
    const v = state[k];
    const name = "data-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
    if (v === true) out[name] = "";
    else if (typeof v === "string" || typeof v === "number") out[name] = v;
  }
  return out;
}

/**
 * The element of a part: `tag` with `own` props (the part's behaviour and data attributes) merged with the user's
 * `props` (className/style may be functions of `state`), or the user's `render` element/function.
 */
export function renderPart(tag, props, state, own) {
  const { render, className, style, ...rest } = props;
  const merged = mergeProps(own, rest);
  const cls = typeof className === "function" ? className(state) : className;
  const st = typeof style === "function" ? style(state) : style;
  if (cls) merged.className = merged.className ? merged.className + " " + cls : cls;
  if (st) merged.style = merged.style ? { ...merged.style, ...st } : st;
  if (typeof render === "function") return render(merged, state);
  // an element: its own props win (className joined, handlers chained), the part's children fill it when it has none
  if (isValidElement(render)) return cloneElement(render, mergeProps(merged, render.props));
  return createElement(tag, merged);
}

/** Controlled when `value` is not undefined; `set` updates the uncontrolled value and calls `onChange`. */
export function useControlled(value, defaultValue, onChange) {
  const [inner, setInner] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const latest = useRef(onChange);
  latest.current = onChange;
  const set = useCallback((next, details) => {
    const d = details || changeDetails("none");
    if (latest.current) latest.current(next, d);
    if (d.isCanceled) return false;
    if (!controlled) setInner(next);
    return true;
  }, [controlled]);
  return [current, set];
}

/** Base UI's `eventDetails` (onOpenChange, onValueChange…). */
export function changeDetails(reason, event) {
  const d = {
    reason, event: event ? event.nativeEvent || event : undefined, trigger: undefined,
    isCanceled: false, isPropagationAllowed: false,
    cancel() { d.isCanceled = true; },
    allowPropagation() { d.isPropagationAllowed = true; },
  };
  return d;
}

/** A stable callback that always calls the latest `fn`. */
export function useEvent(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args) => ref.current && ref.current(...args), []);
}

/** Event objects from native carry no preventBaseUIHandler(); add it (mergeProps' chaining checks the flag). */
export function withBaseUI(handler) {
  return (e) => {
    if (e && !e.preventBaseUIHandler) e.preventBaseUIHandler = () => { e.baseUIHandlerPrevented = true; };
    return handler(e);
  };
}

/** The ids that tie a trigger and its native overlay together (`$nnTrigger` / nn-overlay `for`). */
let nextOverlayId = 1;
export function useOverlayId() {
  const ref = useRef(null);
  if (ref.current === null) ref.current = "o" + nextOverlayId++;
  return ref.current;
}

/** Text of a React node (labels for selects and menus). */
export function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf(node.props.children);
  return "";
}

// Group + GroupLabel (Menu, Select): the label names its group, as Base UI's (aria-labelledby: the label's id; a group
// without a label references nothing and stays unnamed) (halo-a11y)
const GroupLabelContext = createContext(undefined);
export function renderGroup(props, own) {
  const id = useId();
  return createElement(GroupLabelContext.Provider, { value: id }, renderPart("div", props, {}, { role: "group", "aria-labelledby": id, ...own }));
}
export function renderGroupLabel(props, own) {
  return renderPart("div", props, {}, { id: useContext(GroupLabelContext), ...own });
}
