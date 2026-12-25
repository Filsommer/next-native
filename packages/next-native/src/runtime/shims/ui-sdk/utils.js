// Shared pieces of the @ui-sdk/react shims (SPEC §10.1): UI SDK's part conventions over the Base UI shims' renderPart.
//   * every part carries `data-slot` (`dialog-content`, `select-item`…), which UI SDK's web.css and apps style;
//   * state → present/absent `data-*` attributes (`data-open`, `data-checked`…), as Base UI's;
//   * `render` (an element, or `(props, state) => element`), `className` / `style` and `children` as functions of state;
//   * the app's handler runs first and `event.preventDefault()` skips the part's own (UI SDK's rule), which the Base UI
//     shims check as `baseUIHandlerPrevented`;
//   * callbacks get the new value first, then `details` ({ reason, event, cancel() }).
import { createContext, createElement, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { approximate, changeDetails as detailsOf, renderPart } from "../base-ui/utils.js";

export { approximate, changeDetails, mergeProps, textOf, useControlled, useEvent, withBaseUI } from "../base-ui/utils.js";

const isHandler = (k, v) => typeof v === "function" && k.length > 2 && k[0] === "o" && k[1] === "n" && k[2] >= "A" && k[2] <= "Z";

/** The app's handlers, marking the event when they prevented its default (the part then skips its own action). */
export function sdkHandlers(props) {
  let out = props;
  for (const k in props) {
    const h = props[k];
    if (!isHandler(k, h)) continue;
    if (out === props) out = { ...props };
    out[k] = (e, ...rest) => {
      const r = h(e, ...rest);
      if (e && e.defaultPrevented) e.baseUIHandlerPrevented = true;
      return r;
    };
  }
  return out;
}

/**
 * A UI SDK part: `tag` with its `data-slot` and `own` behaviour and attributes, the app's props merged over
 * (className / style / render / children may be functions of `state`).
 */
export function part(tag, slot, props, state, own) {
  let p = sdkHandlers(props);
  if (typeof p.children === "function") p = { ...p, children: p.children(state) };
  return renderPart(tag, p, state, slot ? { "data-slot": slot, ...own } : own);
}

/** Present/absent data attributes. */
export const flag = (b) => (b ? "" : undefined);

/** `data-open` / `data-closed` of a popup's parts. */
export const openAttrs = (open) => ({ "data-open": flag(open), "data-closed": flag(!open) });

/** UI SDK names the displayName of each part (`Dialog`, `DialogTrigger`). */
export function named(parts) {
  for (const k in parts) if (typeof parts[k] === "function" && !parts[k].displayName) parts[k].displayName = k;
  return parts;
}

/** A hidden form field for a named control (UI SDK renders a native input beside the control). */
export { hiddenInput } from "../radix/utils.js";

/** A shortcut as UI SDK shows it: `mod+shift+z` → ⌘⇧Z on Apple platforms, Ctrl+Shift+Z elsewhere. */
export function shortcutText(shortcut) {
  const apple = /iP(hone|ad|od)|Mac/.test((globalThis.navigator && navigator.userAgent) || "");
  const keys = { mod: apple ? "⌘" : "Ctrl", ctrl: apple ? "⌃" : "Ctrl", shift: apple ? "⇧" : "Shift", alt: apple ? "⌥" : "Alt", meta: apple ? "⌘" : "Meta" };
  const parts = String(shortcut || "").split("+").filter(Boolean).map((k) => keys[k.toLowerCase()] || (k.length === 1 ? k.toUpperCase() : k));
  return apple ? parts.join("") : parts.join("+");
}

// A group named by its label (Menu, Select): `aria-labelledby` the label's id, as UI SDK's (and the Base UI shims')
const GroupLabelContext = createContext(undefined);
export function group(slot, props, state, own) {
  const id = useId();
  return createElement(GroupLabelContext.Provider, { value: id }, part("div", slot, props, state, { role: "group", "aria-labelledby": id, ...own }));
}
export const groupLabel = (slot, props, own) => part("div", slot, props, {}, { id: useContext(GroupLabelContext), ...own });

// ---- controllers of the controls (createSwitchController() & co.) ----
// UI SDK's controllers (@ui-sdk/core's kernel/controller.js) forward their methods to the component they are
// attached to, through registered symbols: a control shim attaches its own methods, so a controller made by
// `@ui-sdk/core/<entry>` (or by the shim's own `create…Controller`, the same contract) drives the native control.
const ATTACH = Symbol.for("ui-sdk.controller.attach");
const DETACH = Symbol.for("ui-sdk.controller.detach");
const ATTACHED = Symbol.for("ui-sdk.controller.attached");

/** Whether `c` is a UI SDK controller a component attaches to (core's, or createControlController's). */
export const isAttachable = (c) => c != null && (typeof c === "object" || typeof c === "function") && typeof c[ATTACH] === "function";

/** Attaches `api` to a UI SDK controller (its methods then call `api`'s). */
export const attachController = (c, api) => c[ATTACH](api);

/** `create<Control>Controller()`: methods that call the attached control's, nothing before it mounts (core's contract). */
export function createControlController() {
  let current;
  const methods = new Map();
  return new Proxy(Object.create(null), {
    get(_, k) {
      if (k === ATTACH) return (api) => { current = api; };
      if (k === DETACH) return (api) => { if (current === api) current = undefined; };
      if (k === ATTACHED) return current !== undefined;
      if (typeof k !== "string" || !/^[a-z]/.test(k) || k === "then" || k === "internal") return undefined;
      if (!methods.has(k)) methods.set(k, (...a) => (current && typeof current[k] === "function" ? current[k](...a) : undefined));
      return methods.get(k);
    },
  });
}

/**
 * Attaches a control's methods (`{ getChecked, setChecked, … }`, the latest closures) to its `controller` while it is
 * mounted. A controller that is no UI SDK controller is reported once (`name`: the control).
 */
export function useController(controller, methods, name) {
  const latest = useRef(methods);
  latest.current = methods;
  const [api] = useState(() => {
    const o = {};
    for (const k in methods) o[k] = (...a) => latest.current[k](...a);
    return o;
  });
  useLayoutEffect(() => {
    if (!controller) return undefined;
    if (!isAttachable(controller)) {
      approximate(`ui-sdk-controller-${name}`, `UI SDK ${name}: \`controller\` is not one of UI SDK's controllers (create${name}Controller()); it is ignored`);
      return undefined;
    }
    controller[ATTACH](api);
    return () => controller[DETACH](api);
  }, [controller]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The `{ reason, event }` options of a controller's write as change details (reason "imperative" by default). */
export const writeDetails = (o) => detailsOf((o && o.reason) || "imperative", o && o.event);
