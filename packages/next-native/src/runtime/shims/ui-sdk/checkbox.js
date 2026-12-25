// @ui-sdk/react/checkbox: a <button role="checkbox"> with UI SDK's checked state (true, false or "indeterminate":
// data-checked / -unchecked / -indeterminate, aria-checked "mixed"), styled by the app's CSS. The indicator renders
// while checked or indeterminate (or keepMounted), with data-starting-style / data-ending-style around its enter and
// exit animations (it stays until native reports they ended). CheckboxGroup holds the checked values of the
// checkboxes inside it (by `value`); a `parent` checkbox is checked when all of `allValues` (or the group's
// checkboxes) are, indeterminate when some are, and checks or unchecks the enabled ones. Named, a checked checkbox
// submits its value ("on") through a hidden input, a group's under the group's name. Reasons: press, item-press.
import { createContext, createElement, useContext, useLayoutEffect, useRef, useState } from "react";
import { usePanelPresence } from "../base-ui/disclosure.js";
import { FieldContext, GroupFieldContext, RequiredInput, toggleData, useFieldControl } from "./controls-utils.js";
import { changeDetails, createControlController, flag, hiddenInput, named, part, useControlled, useController, writeDetails } from "./utils.js";

const CheckboxContext = createContext(null);
const GroupContext = createContext(null);

function Checkbox(props) {
  const group = useContext(GroupContext);
  const { checked: checkedProp, defaultChecked = false, onCheckedChange, disabled, readOnly, required = false, name, value, form,
    controller, parent = false, debug, ...rest } = props;
  const fc = useFieldControl({ id: rest.id, required }, true);
  const [own, setOwn] = useControlled(checkedProp, defaultChecked, onCheckedChange);
  const key = value ?? "on";
  const member = group && !parent;
  const register = group && group.register;
  useLayoutEffect(() => (register && !parent ? register(key, !!disabled) : undefined), [register, parent, key, !!disabled]);
  let checked = own;
  if (group) checked = parent ? group.parentChecked() : group.value.includes(key);
  const off = !!(disabled || (group && group.disabled) || (fc && fc.disabled));
  const ro = !!(readOnly || (group && group.readOnly));
  const state = { checked: checked === true, indeterminate: checked === "indeterminate", disabled: off, readOnly: ro, required: !!required };
  const attrs = toggleData({ ...state, checked });
  const press = (e) => {
    if (off || ro) return;
    const next = checked !== true;
    if (!group) return setOwn(next, changeDetails("press", e));
    const d = changeDetails("press", e);
    if (onCheckedChange) onCheckedChange(parent ? (group.allEnabledChecked() ? false : true) : next, d);
    if (d.isCanceled) return;
    if (parent) group.setAll(!group.allEnabledChecked(), e);
    else group.setChild(key, next, e);
  };
  const field = member ? group.name : name ?? (fc ? fc.name : undefined);
  const ref = useRef(null);
  // `controller` (createCheckboxController()): writes as a user would (reason imperative); toggle checks an
  // indeterminate checkbox
  const write = (next, o) => {
    if (off || ro || next === checked) return false;
    const d = writeDetails(o);
    if (!group) return setOwn(next, d);
    if (onCheckedChange) onCheckedChange(next, d);
    if (d.isCanceled) return false;
    if (parent) group.setAll(next === true, o && o.event, d.reason);
    else group.setChild(key, next === true, o && o.event, d.reason);
    return true;
  };
  useController(controller, { getChecked: () => checked, setChecked: write, toggle: (o) => write(checked !== true, o),
    focus: () => ref.current && ref.current.focus() }, "Checkbox");
  return createElement(CheckboxContext.Provider, { value: { state, attrs, checked } },
    part("button", "checkbox", fc ? fc.props(rest) : rest, state, {
      ref, type: "button", role: "checkbox", "aria-checked": checked === "indeterminate" ? "mixed" : checked === true,
      "aria-readonly": ro || undefined, "aria-required": required || undefined, "aria-disabled": off || undefined,
      disabled: off || undefined, ...attrs, onClick: press,
    }),
    checked === true && !parent ? hiddenInput(field, key, member ? group.form ?? form : form) : null,
    required && !parent ? createElement(RequiredInput, { kind: "checkbox", filled: checked === true, disabled: off, form: member ? group.form ?? form : form,
      field: fc ? fc.field : null }) : null);
}

function CheckboxIndicator(props) {
  const c = useContext(CheckboxContext) || { state: {}, attrs: {}, checked: false };
  const { keepMounted, ...rest } = props;
  const presence = usePanelPresence(c.checked !== false);
  if (!presence.mounted && !keepMounted) return null;
  return part("span", "checkbox-indicator", rest, c.state, { ...c.attrs, ...presence.attrs });
}

function CheckboxGroup(props) {
  const { value, defaultValue = [], onValueChange, allValues, disabled, readOnly = false, required = false, name, form, controller,
    debug, ...rest } = props;
  const field = useContext(FieldContext);
  const fc = useFieldControl({ id: rest.id, required }, false);
  const [current, setValue] = useControlled(value, defaultValue, onValueChange);
  const [children, setChildren] = useState([]); // [value, disabled] of the group's checkboxes, in mount order
  const [register] = useState(() => (v, off) => {
    setChildren((list) => [...list.filter(([x]) => x !== v), [v, off]]);
    return () => setChildren((list) => list.filter(([x]) => x !== v));
  });
  const list = current || [];
  const all = allValues ?? children.map(([v]) => v);
  const enabled = all.filter((v) => !children.some(([x, off]) => x === v && off));
  const off = !!(disabled || (fc && fc.disabled));
  const ordered = (vals) => [...vals].sort((a, b) => all.indexOf(a) - all.indexOf(b));
  const group = {
    value: list, disabled: off, readOnly, name: name ?? (fc ? fc.name : undefined), form, register,
    parentChecked: () => (all.length && all.every((v) => list.includes(v)) ? true : all.some((v) => list.includes(v)) ? "indeterminate" : false),
    allEnabledChecked: () => enabled.every((v) => list.includes(v)),
    setChild: (v, on, e, reason = "item-press") => setValue(ordered(on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v)), changeDetails(reason, e)),
    setAll: (on, e, reason = "item-press") => setValue(ordered(on ? [...new Set([...list, ...enabled])] : list.filter((v) => !enabled.includes(v))), changeDetails(reason, e)),
  };
  // `controller` (createCheckboxGroupController()): the checked values, written as a user would (reason imperative)
  const groupRef = useRef(null);
  useController(controller, {
    getValue: () => list,
    setValue: (next, o) => {
      const v = ordered(next || []);
      if (off || readOnly || (v.length === list.length && v.every((x, i) => x === list[i]))) return false;
      return setValue(v, writeDetails(o));
    },
    focus: () => { const b = groupRef.current && groupRef.current.querySelector && groupRef.current.querySelector("[data-slot=checkbox]:not([disabled])"); if (b && b.focus) b.focus(); },
  }, "CheckboxGroup");
  const state = { value: list, disabled: off, readOnly: !!readOnly, required: !!required };
  return createElement(GroupFieldContext.Provider, { value: field }, createElement(GroupContext.Provider, { value: group },
    part("div", "checkbox-group", fc ? fc.props(rest) : rest, state, {
      ref: groupRef, role: "group", "aria-disabled": off || undefined, "data-disabled": flag(off), "data-readonly": flag(readOnly), "data-required": flag(required),
    }),
    // a required group: one of its checkboxes checked (UI SDK's unnamed group input)
    required ? createElement(RequiredInput, { kind: "checkbox", filled: list.length > 0, disabled: off, form, field: fc ? fc.field : null }) : null));
}

named({ Checkbox, CheckboxGroup, CheckboxIndicator });
export { Checkbox, CheckboxGroup, CheckboxIndicator };
export const createCheckboxController = createControlController;
export const createCheckboxGroupController = createControlController;
