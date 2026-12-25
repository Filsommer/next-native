// @radix-ui/react-checkbox, react-switch, react-radio-group, react-toggle and react-toggle-group: React state plus
// Radix's data-state attributes (checked/unchecked/indeterminate, on/off), styled by the app's CSS like any element.
// Named controls render a hidden <input> so form submission (Server Actions) sees them as Radix's bubble inputs.
import { createContext, createElement, useContext } from "react";
import { useControlled, withBaseUI } from "../base-ui/utils.js";
import { checkedState, flag, hiddenInput, names, part, scope } from "./utils.js";

const one = (fn) => fn && ((v) => fn(v));
const StateContext = createContext(null);

/** Checkbox / Switch root: a button; `children` are its Indicator / Thumb. */
function checkable(role) {
  return function Root(props) {
    const { checked, defaultChecked = false, onCheckedChange, disabled, required, name, value = "on", form, ...rest } = props;
    const [c, setChecked] = useControlled(checked, defaultChecked, one(onCheckedChange));
    const state = { state: checkedState(c), disabled };
    return createElement(StateContext.Provider, { value: state },
      part("button", rest, {
        type: "button", role, "aria-checked": c === "indeterminate" ? "mixed" : !!c, "aria-required": required || undefined,
        value, disabled: disabled || undefined, "data-state": state.state, "data-disabled": flag(disabled),
        onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) setChecked(c === "indeterminate" ? true : !c); }),
      }),
      c ? hiddenInput(name, value, form) : null);
  };
}

/** Indicator / Thumb: the root's state; an indicator renders only when checked (or indeterminate), unless forceMount. */
function statePart(onlyWhenChecked, style) {
  return function Part(props) {
    const s = useContext(StateContext) || { state: "unchecked" };
    const { forceMount, ...rest } = props;
    if (onlyWhenChecked && s.state === "unchecked" && !forceMount) return null;
    return part("span", rest, { "data-state": s.state, "data-disabled": flag(s.disabled), style });
  };
}

export const checkbox = names("Checkbox", { Root: checkable("checkbox"), Indicator: statePart(true, { pointerEvents: "none" }) });
export const switchParts = names("Switch", { Root: checkable("switch"), Thumb: statePart(false) });

// ---- RadioGroup ----

const RadioContext = createContext(null);

function RadioGroupRoot(props) {
  const { value, defaultValue, onValueChange, disabled, required, name, form, orientation, dir, loop, ...rest } = props;
  const [current, setValue] = useControlled(value, defaultValue, one(onValueChange));
  return createElement(RadioContext.Provider, { value: { value: current, setValue, disabled, orientation } },
    part("div", rest, { role: "radiogroup", "aria-required": required || undefined, "aria-orientation": orientation, dir, "data-disabled": flag(disabled) }),
    current == null ? null : hiddenInput(name, current, form));
}

function RadioGroupItem(props) {
  const g = useContext(RadioContext) || {};
  const { value, disabled: own, ...rest } = props;
  const disabled = !!(own || g.disabled);
  const checked = g.value === value;
  const state = { state: checked ? "checked" : "unchecked", disabled };
  return createElement(StateContext.Provider, { value: state }, part("button", rest, {
    type: "button", role: "radio", "aria-checked": checked, value, disabled: disabled || undefined, tabIndex: checked ? 0 : -1,
    "data-state": state.state, "data-disabled": flag(disabled), "data-orientation": g.orientation,
    onClick: withBaseUI((e) => { if (!disabled && !checked && !e.baseUIHandlerPrevented && g.setValue) g.setValue(value); }),
  }));
}

export const radioGroup = names("RadioGroup", { Root: RadioGroupRoot, Item: RadioGroupItem, Indicator: statePart(true) });

// ---- Toggle, ToggleGroup ----

function Toggle(props) {
  const { pressed, defaultPressed = false, onPressedChange, disabled, ...rest } = props;
  const [on, setOn] = useControlled(pressed, defaultPressed, one(onPressedChange));
  return part("button", rest, {
    type: "button", "aria-pressed": !!on, disabled: disabled || undefined, "data-state": on ? "on" : "off", "data-disabled": flag(disabled),
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) setOn(!on); }),
  });
}

const GroupContext = createContext(null);

function ToggleGroupRoot(props) {
  const { type = "single", value, defaultValue, onValueChange, disabled, rovingFocus, loop, orientation, dir, ...rest } = props;
  const multiple = type === "multiple";
  const [current, setValue] = useControlled(value, defaultValue ?? (multiple ? [] : ""), one(onValueChange));
  const list = multiple ? current || [] : current ? [current] : [];
  const toggle = (v, on) => setValue(multiple ? (on ? [...list, v] : list.filter((x) => x !== v)) : on ? v : "");
  return createElement(GroupContext.Provider, { value: { list, toggle, disabled, multiple, orientation } },
    part("div", rest, { role: multiple ? "toolbar" : "radiogroup", dir, "data-orientation": orientation }));
}

function ToggleGroupItem(props) {
  const g = useContext(GroupContext);
  const { value, disabled: own, ...rest } = props;
  const disabled = !!(own || g.disabled);
  const on = g.list.includes(value);
  return part("button", rest, {
    type: "button", ...(g.multiple ? { "aria-pressed": on } : { role: "radio", "aria-checked": on }), disabled: disabled || undefined,
    tabIndex: on ? 0 : -1, "data-state": on ? "on" : "off", "data-disabled": flag(disabled), "data-orientation": g.orientation,
    onClick: withBaseUI((e) => { if (!disabled && !e.baseUIHandlerPrevented) g.toggle(value, !on); }),
  });
}

export const toggle = names("Toggle", { Root: Toggle });
export const toggleGroup = names("ToggleGroup", { Root: ToggleGroupRoot, Item: ToggleGroupItem });
export { scope };
