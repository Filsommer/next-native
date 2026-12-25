// Shared pieces of the Radix UI shims (SPEC §10.1): Radix's part conventions over the Base UI shims' renderPart.
//   * `asChild`: the part's props merge into its only child (Radix Slot: the child's props win, className joined, style
//     merged, both handlers run);
//   * a handler that calls preventDefault() skips the part's own behaviour (Radix's composeEventHandlers), which the
//     Base UI shims check as `baseUIHandlerPrevented`;
//   * `data-state` instead of Base UI's data-open/data-checked… (shadcn's Radix styles, and shadcn's `data-open:`
//     variants, match `[data-state=open]`).
import { cloneElement, createElement, isValidElement } from "react";
import { renderPart } from "../base-ui/utils.js";

const isHandler = (k, v) => typeof v === "function" && k.length > 2 && k[0] === "o" && k[1] === "n" && k[2] >= "A" && k[2] <= "Z";

/** The user's handlers, marking the event when they prevented its default (the part then skips its own action). */
function radixHandlers(props) {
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

/** Radix part props → renderPart props: `asChild` renders the child (as Base UI's `render` element). */
export function slot(props) {
  const { asChild, children, ...rest } = props;
  const out = radixHandlers(rest);
  if (asChild && isValidElement(children)) out.render = cloneElement(children, radixHandlers(children.props));
  else out.children = children;
  return out;
}

/** A Radix part: `tag` (or the asChild child) with `own` behaviour and attributes, the user's props merged over. */
export const part = (tag, props, own) => renderPart(tag, slot(props), {}, own);

export const openState = (open) => (open ? "open" : "closed");
export const checkedState = (c) => (c === "indeterminate" ? "indeterminate" : c ? "checked" : "unchecked");
export const flag = (b) => (b ? "" : undefined);

/** A hidden form field for a named control (Radix renders a bubble <input> inside forms). */
export const hiddenInput = (name, value, form, key) =>
  name == null || value == null ? null : createElement("input", { key, type: "hidden", name, value, form });

/**
 * Builds a Radix module's exports: short names (`Root`, `Trigger`) and the long ones (`Dialog`, `DialogTrigger`); the
 * Root's long name is the primitive's own (`Dialog`).
 */
export function names(name, parts) {
  const out = {};
  for (const k in parts) {
    const fn = parts[k];
    if (typeof fn === "function" && !fn.displayName) fn.displayName = `${name}.${k}`;
    out[k] = fn;
    out[k === "Root" ? name : name + k] = fn;
  }
  return out;
}

/** Radix scopes (`createDialogScope`): other packages compose scoped contexts with them; the shims have none. */
export function scope() {
  const create = () => () => ({});
  create.scopeName = "nn";
  return create;
}
